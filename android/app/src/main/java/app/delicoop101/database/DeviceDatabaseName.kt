package app.delicoop101.database

import java.util.Locale

/** Resolves one stable native database name from the device's assigned code. */
internal object DeviceDatabaseName {
    const val BASE_NAME = "delicoop101_database"

    fun normalize(deviceCode: String?): String {
        val normalized = (deviceCode ?: "")
            .trim()
            .filter { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' }
            .uppercase(Locale.ROOT)

        require(normalized.isNotEmpty()) { "Assigned device code is required before opening local storage" }
        return normalized
    }

    fun databaseName(deviceCode: String?): String = "${BASE_NAME}_${normalize(deviceCode)}"
}