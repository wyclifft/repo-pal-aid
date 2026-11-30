package app.delicoop101.database

import android.content.ContentValues
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import android.util.Log
import java.io.File

/**
 * Merges a legacy database into the active device database inside one SQLite transaction.
 * Source files are deliberately left in place; the caller removes them only after verification
 * and a successful current-device backup.
 */
internal object DatabaseConsolidator {
    private const val TAG = "DatabaseConsolidator"
    private const val SOURCE_SCHEMA = "legacy_source"

    private data class Column(val name: String, val type: String, val primaryKeyOrder: Int)

    fun merge(source: File, target: File): Boolean {
        if (!source.exists() || source.length() <= 0L || !target.exists() || target.length() <= 0L) {
            Log.w(TAG, "[MERGE] Refusing invalid database files: source=${source.name}, target=${target.name}")
            return false
        }
        if (runCatching { source.canonicalPath == target.canonicalPath }.getOrDefault(false)) return true

        var database: SQLiteDatabase? = null
        var attached = false
        try {
            database = SQLiteDatabase.openDatabase(target.absolutePath, null, SQLiteDatabase.OPEN_READWRITE)
            database.execSQL("ATTACH DATABASE ? AS $SOURCE_SCHEMA", arrayOf(source.absolutePath))
            attached = true
            database.beginTransaction()
            try {
                val tables = readSourceTableNames(database)
                tables.forEach { tableName ->
                    mergeTable(database, tableName)
                }
                verifyPendingRecords(database)
                database.setTransactionSuccessful()
            } finally {
                database.endTransaction()
            }
            Log.i(TAG, "[MERGE] Verified and merged ${source.name} into ${target.name}")
            return true
        } catch (error: Exception) {
            Log.e(TAG, "[MERGE] Kept ${source.name}; merge into ${target.name} failed: ${error.message}", error)
            return false
        } finally {
            if (attached) {
                try {
                    database?.execSQL("DETACH DATABASE $SOURCE_SCHEMA")
                } catch (error: Exception) {
                    Log.w(TAG, "[MERGE] Could not detach ${source.name}: ${error.message}")
                }
            }
            database?.close()
        }
    }

    private fun readSourceTableNames(database: SQLiteDatabase): List<String> {
        val names = mutableListOf<String>()
        database.rawQuery(
            "SELECT name FROM $SOURCE_SCHEMA.sqlite_master WHERE type='table' " +
                "AND name NOT LIKE 'sqlite_%' " +
                "AND name NOT IN ('android_metadata', 'room_master_table') ORDER BY name",
            null
        ).use { cursor ->
            while (cursor.moveToNext()) names.add(cursor.getString(0))
        }
        return names
    }

    private fun mergeTable(database: SQLiteDatabase, tableName: String) {
        val sourceColumns = readColumns(database, SOURCE_SCHEMA, tableName)
        val targetColumns = readColumns(database, "main", tableName)
        check(sourceColumns.isNotEmpty()) { "Legacy table $tableName has no readable columns" }
        check(targetColumns.isNotEmpty()) { "Active database is missing legacy table $tableName" }

        val targetColumnNames = targetColumns.map { it.name }.toSet()
        val commonColumns = sourceColumns.filter { it.name in targetColumnNames }
        check(commonColumns.isNotEmpty()) { "No compatible columns for legacy table $tableName" }

        val autoId = sourceColumns.singleOrNull { it.primaryKeyOrder == 1 }
            ?.takeIf { it.type.equals("INTEGER", ignoreCase = true) }
        val selected = commonColumns.joinToString(", ") { quoteIdentifier(it.name) }
        val query = "SELECT $selected FROM $SOURCE_SCHEMA.${quoteIdentifier(tableName)}"
        database.rawQuery(query, null).use { cursor ->
            while (cursor.moveToNext()) {
                val values = cursor.toContentValues(commonColumns)
                val ignored = autoId?.name?.let(::setOf).orEmpty()
                if (containsEquivalentRow(database, tableName, values, ignored)) continue

                val fullInsert = database.insertWithOnConflict(
                    "main.${quoteIdentifier(tableName)}",
                    null,
                    values,
                    SQLiteDatabase.CONFLICT_IGNORE
                )
                if (fullInsert >= 0L) continue

                if (autoId != null) {
                    val withoutId = ContentValues(values).apply { remove(autoId.name) }
                    val generatedIdInsert = database.insertWithOnConflict(
                        "main.${quoteIdentifier(tableName)}",
                        null,
                        withoutId,
                        SQLiteDatabase.CONFLICT_IGNORE
                    )
                    if (generatedIdInsert >= 0L) continue
                }

                if (tableName == "sync_records" && mergeDuplicatePendingRecord(database, values)) continue
                if (containsEquivalentRow(database, tableName, values, ignored)) continue

                throw SQLiteException("Conflicting non-identical row in legacy table $tableName")
            }
        }
    }

    private fun readColumns(database: SQLiteDatabase, schema: String, tableName: String): List<Column> {
        val columns = mutableListOf<Column>()
        database.rawQuery(
            "PRAGMA $schema.table_info(${quoteLiteral(tableName)})",
            null
        ).use { cursor ->
            val nameIndex = cursor.getColumnIndex("name")
            val typeIndex = cursor.getColumnIndex("type")
            val primaryKeyIndex = cursor.getColumnIndex("pk")
            while (cursor.moveToNext()) {
                columns.add(
                    Column(
                        name = cursor.getString(nameIndex),
                        type = cursor.getString(typeIndex) ?: "",
                        primaryKeyOrder = cursor.getInt(primaryKeyIndex)
                    )
                )
            }
        }
        return columns
    }

    private fun Cursor.toContentValues(columns: List<Column>): ContentValues {
        val values = ContentValues(columns.size)
        columns.forEachIndexed { index, column ->
            when (getType(index)) {
                Cursor.FIELD_TYPE_NULL -> values.putNull(column.name)
                Cursor.FIELD_TYPE_INTEGER -> values.put(column.name, getLong(index))
                Cursor.FIELD_TYPE_FLOAT -> values.put(column.name, getDouble(index))
                Cursor.FIELD_TYPE_BLOB -> values.put(column.name, getBlob(index))
                else -> values.put(column.name, getString(index))
            }
        }
        return values
    }

    private fun containsEquivalentRow(
        database: SQLiteDatabase,
        tableName: String,
        values: ContentValues,
        ignoredColumns: Set<String>
    ): Boolean {
        val columns = values.keySet().filterNot { it in ignoredColumns }
        if (columns.isEmpty() || columns.any { values.get(it) is ByteArray }) return false

        val where = columns.joinToString(" AND ") { "${quoteIdentifier(it)} IS ?" }
        val arguments = columns.map { values.get(it)?.toString() }.toTypedArray()
        database.rawQuery(
            "SELECT 1 FROM main.${quoteIdentifier(tableName)} WHERE $where LIMIT 1",
            arguments
        ).use { cursor -> return cursor.moveToFirst() }
    }

    private fun mergeDuplicatePendingRecord(database: SQLiteDatabase, source: ContentValues): Boolean {
        val reference = source.getAsString("reference_no")?.trim().orEmpty()
        if (reference.isEmpty()) return false

        database.rawQuery(
            "SELECT record_type, payload, is_synced, sync_attempts, last_error, backend_id, updated_at " +
                "FROM main.sync_records WHERE reference_no=? LIMIT 1",
            arrayOf(reference)
        ).use { cursor ->
            if (!cursor.moveToFirst()) return false
            val sourceType = source.getAsString("record_type")
            val sourcePayload = source.getAsString("payload")
            if (cursor.getString(0) != sourceType || cursor.getString(1) != sourcePayload) {
                throw SQLiteException("Pending reference collision for $reference; legacy source retained")
            }

            val sourceSynced = source.getAsInteger("is_synced") ?: 0
            val targetSynced = cursor.getInt(2)
            val keepPending = sourceSynced == 0 || targetSynced == 0
            val updates = ContentValues().apply {
                put("is_synced", if (keepPending) 0 else 1)
                if (keepPending) putNull("synced_at")
                put("sync_attempts", maxOf(source.getAsInteger("sync_attempts") ?: 0, cursor.getInt(3)))
                val targetError = cursor.getString(4)
                val sourceError = source.getAsString("last_error")
                put("last_error", targetError?.takeIf { it.isNotBlank() } ?: sourceError)
                val targetBackendId = if (cursor.isNull(5)) null else cursor.getLong(5)
                val sourceBackendId = source.getAsLong("backend_id")
                val backendId = targetBackendId ?: sourceBackendId
                if (backendId == null) putNull("backend_id") else put("backend_id", backendId)
                put("updated_at", maxOf(source.getAsLong("updated_at") ?: 0L, cursor.getLong(6)))
            }
            database.update(
                "main.sync_records",
                updates,
                "reference_no=?",
                arrayOf(reference)
            )
            return true
        }
    }

    private fun verifyPendingRecords(database: SQLiteDatabase) {
        val sourceHasPending = database.rawQuery(
            "SELECT reference_no, record_type, payload FROM $SOURCE_SCHEMA.sync_records WHERE is_synced=0",
            null
        )
        if (sourceHasPending.columnCount == 0) {
            sourceHasPending.close()
            return
        }
        sourceHasPending.use { cursor ->
            while (cursor.moveToNext()) {
                val reference = cursor.getString(0)
                database.rawQuery(
                    "SELECT record_type, payload, is_synced FROM main.sync_records WHERE reference_no=? LIMIT 1",
                    arrayOf(reference)
                ).use { targetCursor ->
                    check(targetCursor.moveToFirst()) { "Pending transaction $reference was not copied" }
                    check(targetCursor.getString(0) == cursor.getString(1)) { "Pending transaction type changed for $reference" }
                    check(targetCursor.getString(1) == cursor.getString(2)) { "Pending transaction payload changed for $reference" }
                    check(targetCursor.getInt(2) == 0) { "Pending transaction $reference was incorrectly marked synced" }
                }
            }
        }
    }

    private fun quoteIdentifier(value: String): String = "\"${value.replace("\"", "\"\"")}\""

    private fun quoteLiteral(value: String): String = "'${value.replace("'", "''")}'"
}