package app.delicoop101.database

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Manages legacy background backfill from `sync_records` to domain tables like `em_transaction`.
 * Operates strictly on Dispatchers.IO to prevent any UI thread lag or startup delay.
 */
object BackfillManager {

    private const val TAG = "BackfillManager"
    private val isRunning = AtomicBoolean(false)
    private val isCompleted = AtomicBoolean(false)
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    /**
     * Asynchronously triggers backfill if not already completed or running.
     */
    fun triggerBackfillIfNeeded(context: Context) {
        if (isCompleted.get() || !isRunning.compareAndSet(false, true)) {
            Log.d(TAG, "[BACKFILL] Backfill already running or completed. Skipping.")
            return
        }

        scope.launch {
            try {
                Log.d(TAG, "[BACKFILL] Starting asynchronous backfill from sync_records to em_transaction...")
                val db = DelicoopDatabase.getInstance(context)
                val syncRecords = db.syncRecordDao().getRecent(5000)

                if (syncRecords.isEmpty()) {
                    Log.d(TAG, "[BACKFILL] No sync_records found. Backfill complete.")
                    isCompleted.set(true)
                    isRunning.set(false)
                    return@launch
                }

                val newTransactions = mutableListOf<EmTransaction>()

                for (record in syncRecords) {
                    val refNo = record.referenceNo.trim()
                    if (refNo.isEmpty()) continue

                    // Support all transaction domain record types
                    val recType = record.recordType.lowercase()
                    if (recType != "milk_collection" && recType != "milk" && recType != "milk_sale" &&
                        recType != "store_sale" && recType != "store" && recType != "sale" &&
                        recType != "ai_sale" && recType != "ai" && recType != "ai_service") {
                        continue
                    }

                    // Parse JSON payload
                    val parsedTx = parsePayloadToTransaction(record, refNo) ?: continue

                    // Check if already in em_transaction
                    val existing = db.emTransactionDao().getByRefNo(refNo)
                    if (existing != null) {
                        // Repair existing record if any fields were empty or incorrectly mapped
                        val needsRepair = (existing.memberno.isBlank() && parsedTx.memberno.isNotBlank()) ||
                                (existing.clerk.isBlank() && parsedTx.clerk.isNotBlank()) ||
                                (existing.clerk == existing.userId && parsedTx.clerk != parsedTx.userId) ||
                                (existing.deviceserial.isBlank() && parsedTx.deviceserial.isNotBlank()) ||
                                (existing.icode.isBlank() && parsedTx.icode.isNotBlank()) ||
                                (existing.amount == 0.0 && parsedTx.amount > 0.0) ||
                                (existing.iprice == 0.0 && parsedTx.iprice > 0.0) ||
                                (existing.Uploadrefno.isBlank() && parsedTx.Uploadrefno.isNotBlank()) ||
                                (existing.CAN.isBlank() && parsedTx.CAN.isNotBlank()) ||
                                (existing.cRoute.isBlank() || (existing.cRoute == existing.route && parsedTx.cRoute != parsedTx.route)) ||
                                (existing.cowname.isBlank() && parsedTx.cowname.isNotBlank()) ||
                                (existing.cowbreed.isBlank() && parsedTx.cowbreed.isNotBlank()) ||
                                (existing.noofcalfs == 0 && parsedTx.noofcalfs > 0)

                        if (needsRepair) {
                            val updatedTx = existing.copy(
                                memberno = if (existing.memberno.isBlank()) parsedTx.memberno else existing.memberno,
                                clerk = if (existing.clerk.isBlank() || existing.clerk == existing.userId) parsedTx.clerk else existing.clerk,
                                deviceserial = if (existing.deviceserial.isBlank()) parsedTx.deviceserial else existing.deviceserial,
                                icode = if (existing.icode.isBlank()) parsedTx.icode else existing.icode,
                                amount = if (existing.amount == 0.0) parsedTx.amount else existing.amount,
                                iprice = if (existing.iprice == 0.0) parsedTx.iprice else existing.iprice,
                                Uploadrefno = if (existing.Uploadrefno.isBlank()) parsedTx.Uploadrefno else existing.Uploadrefno,
                                CAN = if (existing.CAN.isBlank()) parsedTx.CAN else existing.CAN,
                                Transtype = if (existing.Transtype.isBlank()) parsedTx.Transtype else existing.Transtype,
                                cRoute = if (existing.cRoute.isBlank() || existing.cRoute == existing.route) parsedTx.cRoute else existing.cRoute,
                                cowname = if (existing.cowname.isBlank()) parsedTx.cowname else existing.cowname,
                                cowbreed = if (existing.cowbreed.isBlank()) parsedTx.cowbreed else existing.cowbreed,
                                noofcalfs = if (existing.noofcalfs == 0) parsedTx.noofcalfs else existing.noofcalfs
                            )
                            newTransactions.add(updatedTx)
                        }
                        continue
                    }

                    newTransactions.add(parsedTx)
                }

                if (newTransactions.isNotEmpty()) {
                    db.emTransactionDao().insertAll(newTransactions)
                    Log.d(TAG, "[BACKFILL] Successfully backfilled/repaired ${newTransactions.size} transactions into em_transaction")
                    DatabaseLogger.info(TAG, "Legacy backfill complete", "count=${newTransactions.size}")

                    // Backup after populating em_transaction
                    DatabaseBackupManager.backupDatabase(context)
                } else {
                    Log.d(TAG, "[BACKFILL] All sync_records already exist in em_transaction.")
                }

                isCompleted.set(true)
            } catch (e: Exception) {
                Log.e(TAG, "[BACKFILL] Error during legacy backfill: ${e.message}", e)
                DatabaseLogger.error(TAG, "Backfill error", e.message)
            } finally {
                isRunning.set(false)
            }
        }
    }

    /**
     * Safely converts a SyncRecord JSON payload into an EmTransaction instance.
     */
    fun parsePayloadToTransaction(record: SyncRecord, refNo: String): EmTransaction? {
        return try {
            val json = JSONObject(record.payload)

            var memberNo = json.optString("memberno", "").trim()
            if (memberNo.isBlank()) memberNo = json.optString("memberNo", "").trim()
            if (memberNo.isBlank()) memberNo = json.optString("farmer_id", "").trim()
            if (memberNo.isBlank()) memberNo = json.optString("farmerId", "").trim()
            if (memberNo.isBlank()) memberNo = json.optString("farmerno", "").trim()
            if (memberNo.isBlank()) memberNo = json.optString("farmerNo", "").trim()
            if (memberNo.isBlank()) memberNo = json.optString("mcode", "").trim()
            if (memberNo.isBlank()) memberNo = json.optString("mno", "").trim()

            val weightVal = json.optDouble("weight", json.optDouble("quantity", json.optDouble("qty", 0.0)))
            val weight = if (weightVal.isNaN()) 0.0 else weightVal

            val priceVal = json.optDouble("iprice", json.optDouble("price", 0.0))
            val price = if (priceVal.isNaN()) 0.0 else priceVal

            var amountVal = json.optDouble("amount", json.optDouble("total", 0.0))
            if (amountVal.isNaN() || amountVal == 0.0) {
                if (weight > 0.0 && price > 0.0) {
                    amountVal = weight * price
                } else {
                    amountVal = 0.0
                }
            }
            val amount = amountVal

            val vatVal = json.optDouble("ivat", json.optDouble("vat", 0.0))
            val vat = if (vatVal.isNaN()) 0.0 else vatVal

            var clerk = json.optString("clerk_name", "").trim()
            if (clerk.isBlank()) clerk = json.optString("clerkName", "").trim()
            if (clerk.isBlank()) clerk = json.optString("username", "").trim()
            if (clerk.isBlank()) clerk = json.optString("clerk", "").trim()
            if (clerk.isBlank()) clerk = json.optString("user", "").trim()
            if (clerk.isBlank()) clerk = json.optString("userId", record.userId ?: "").trim()

            var deviceSerial = json.optString("deviceserial", "").trim()
            if (deviceSerial.isBlank()) deviceSerial = json.optString("deviceSerial", "").trim()
            if (deviceSerial.isBlank()) deviceSerial = json.optString("device_fingerprint", "").trim()
            if (deviceSerial.isBlank()) deviceSerial = json.optString("devcode", "").trim()
            if (deviceSerial.isBlank()) deviceSerial = json.optString("devCode", "").trim()

            val selectedRoute = json.optString("route", json.optString("locationCode", json.optString("selectedRoute", ""))).trim()

            var memberRoute = json.optString("memberRoute", "").trim()
            if (memberRoute.isBlank()) memberRoute = json.optString("member_route", "").trim()
            if (memberRoute.isBlank()) memberRoute = json.optString("c_route", "").trim()
            if (memberRoute.isBlank()) memberRoute = json.optString("cRoute", "").trim()
            if (memberRoute.isBlank()) memberRoute = json.optString("farmer_route", selectedRoute).trim()

            val session = json.optString("session", "").trim()
            val transdate = json.optString("transdate", json.optString("transDate", json.optString("collection_date", json.optString("date", "")))).trim()

            var transtime = json.optString("transtime", json.optString("transTime", json.optString("time", ""))).trim()
            if (transtime.isBlank() && record.createdAt > 0) {
                val sdf = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US)
                transtime = sdf.format(java.util.Date(record.createdAt))
            }

            var icode = json.optString("icode", "").trim()
            if (icode.isBlank()) icode = json.optString("product_code", "").trim()
            if (icode.isBlank()) icode = json.optString("productCode", "").trim()
            if (icode.isBlank()) icode = json.optString("item_code", "").trim()
            if (icode.isBlank()) icode = json.optString("itemCode", "").trim()

            val ccode = json.optString("ccode", "").trim()

            var can = json.optString("CAN", "").trim()
            if (can.isBlank()) can = json.optString("can", "").trim()
            if (can.isBlank()) can = json.optString("season", "").trim()
            if (can.isBlank()) can = json.optString("season_code", "").trim()
            if (can.isBlank()) can = json.optString("session_label", "").trim()

            var transtype = json.optString("Transtype", "").trim()
            if (transtype.isBlank()) transtype = json.optString("transtype", "").trim()
            if (transtype.isBlank()) {
                transtype = when (record.recordType.lowercase()) {
                    "store_sale", "store", "sale" -> "5"
                    "ai_sale", "ai", "ai_service" -> "6"
                    "milk_sale", "produce_sale" -> "2"
                    else -> "1"
                }
            }

            var uploadRefNo = json.optString("Uploadrefno", "").trim()
            if (uploadRefNo.isBlank()) uploadRefNo = json.optString("uploadrefno", "").trim()
            if (uploadRefNo.isBlank()) uploadRefNo = json.optString("uploadRefNo", "").trim()
            if (uploadRefNo.isBlank()) uploadRefNo = json.optString("reference_no", refNo).trim()

            val cowName = json.optString("cowname", json.optString("cowName", json.optString("cow_name", ""))).trim()
            val cowBreed = json.optString("cowbreed", json.optString("cowBreed", json.optString("cow_breed", ""))).trim()
            val noOfCalfs = json.optInt("noofcalfs", json.optInt("noOfCalfs", json.optInt("numberOfCalves", json.optInt("number_of_calves", 0))))
            val aiBreed = json.optString("aibreed", json.optString("aiBreed", json.optString("bullcode", json.optString("bullCode", "")))).trim()
            val milkSessionId = json.optString("milk_session_id", json.optString("milkSessionId", "")).trim()
            val uploaded = if (record.isSynced) 1 else 0
            val uploadBatchTotal = json.optInt("upload_batch_total", json.optInt("uploadBatchTotal", json.optInt("UploadBatchTotal", 1)))

            EmTransaction(
                transrefno = refNo,
                userId = record.userId ?: clerk,
                clerk = clerk,
                deviceserial = deviceSerial,
                memberno = memberNo,
                route = selectedRoute,
                weight = weight,
                session = session,
                transdate = transdate,
                transtime = transtime,
                CAN = can,
                Transtype = transtype,
                Uploadrefno = uploadRefNo,
                processed = 0,
                uploaded = uploaded,
                ccode = ccode,
                ivat = vat,
                iprice = price,
                amount = amount,
                icode = icode,
                cowname = cowName,
                cowbreed = cowBreed,
                noofcalfs = noOfCalfs,
                aibreed = aiBreed,
                milkSessionId = milkSessionId,
                time = record.createdAt,
                cRoute = memberRoute,
                capType = json.optInt("capType", 1),
                onlineMode = json.optInt("onlineMode", 0),
                uploadBatchTotal = uploadBatchTotal
            )
        } catch (e: Exception) {
            Log.w(TAG, "[BACKFILL] Could not parse payload for ref $refNo: ${e.message}")
            null
        }
    }
}
