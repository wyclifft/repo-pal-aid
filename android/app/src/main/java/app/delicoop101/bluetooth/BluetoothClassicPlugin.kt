package app.delicoop101.bluetooth

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.ActivityCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import java.io.IOException
import java.io.InputStream
import java.util.UUID

/**
 * Capacitor plugin for Classic Bluetooth (SPP) communication.
 * Used for connecting to Bluetooth scales and printers.
 */
@CapacitorPlugin(
    name = "BluetoothClassic",
    permissions = [
        Permission(
            strings = [Manifest.permission.BLUETOOTH],
            alias = "bluetooth"
        ),
        Permission(
            strings = [Manifest.permission.BLUETOOTH_ADMIN],
            alias = "bluetoothAdmin"
        ),
        Permission(
            strings = [Manifest.permission.BLUETOOTH_CONNECT],
            alias = "bluetoothConnect"
        ),
        Permission(
            strings = [Manifest.permission.BLUETOOTH_SCAN],
            alias = "bluetoothScan"
        ),
        Permission(
            strings = [Manifest.permission.ACCESS_FINE_LOCATION],
            alias = "location"
        )
    ]
)
class BluetoothClassicPlugin : Plugin() {

    companion object {
        private const val TAG = "BluetoothClassic"
        // Standard SPP UUID for serial communication
        private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    }

    private data class RoleConnection(
        var socket: BluetoothSocket? = null,
        var device: BluetoothDevice? = null,
        var inputStream: InputStream? = null,
        var readJob: Job? = null
    )

    private var bluetoothAdapter: BluetoothAdapter? = null
    private val connections = mutableMapOf(
        "scale" to RoleConnection(),
        "printer" to RoleConnection()
    )
    private val pluginConnectMutex = Mutex()
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private val pluginConnectingRoles = java.util.Collections.synchronizedSet(mutableSetOf<String>())

    override fun load() {
        try {
            val bluetoothManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            bluetoothAdapter = bluetoothManager?.adapter ?: BluetoothAdapter.getDefaultAdapter()
            Log.d(TAG, "[BT] Plugin loaded, adapter available: ${bluetoothAdapter != null}, enabled: ${bluetoothAdapter?.isEnabled == true}, sdk: ${Build.VERSION.SDK_INT}")
            registerBluetoothReceiver()
        } catch (t: Throwable) {
            // Never let load() throw — a thrown load() causes Capacitor to drop
            // the plugin's method table so every JS call resolves to "not implemented".
            Log.e(TAG, "[BT] Plugin load failed: ${t.message}", t)
            bluetoothAdapter = null
        }
    }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        Log.d(TAG, "[BT] isAvailable invoked, adapter=${bluetoothAdapter != null}, enabled=${bluetoothAdapter?.isEnabled == true}, sdk=${Build.VERSION.SDK_INT}")
        val result = JSObject()
        result.put("available", bluetoothAdapter != null)
        result.put("enabled", bluetoothAdapter?.isEnabled == true)
        result.put("sdk", Build.VERSION.SDK_INT)
        call.resolve(result)
    }


    @PluginMethod
    fun isEnabled(call: PluginCall) {
        val result = JSObject()
        result.put("enabled", bluetoothAdapter?.isEnabled == true)
        call.resolve(result)
    }

    /**
     * Request Bluetooth permissions explicitly. On Android 12+ (API 31+) this
     * requests BLUETOOTH_SCAN + BLUETOOTH_CONNECT; on older versions it falls
     * back to BLUETOOTH + BLUETOOTH_ADMIN + ACCESS_FINE_LOCATION (already auto-granted at install).
     * Resolves { granted: Boolean }.
     */
    @PluginMethod
    fun requestBluetoothPermissions(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            val result = JSObject()
            result.put("granted", true)
            result.put("legacyInstallTime", true)
            call.resolve(result)
            return
        }

        if (hasBluetoothPermissions()) {
            val result = JSObject()
            result.put("granted", true)
            call.resolve(result)
            return
        }

        val aliases: Array<String> = arrayOf("bluetoothScan", "bluetoothConnect")
        requestPermissionForAliases(aliases, call, "bluetoothPermsCallback")
    }

    @PermissionCallback
    private fun bluetoothPermsCallback(call: PluginCall) {
        val granted = hasBluetoothPermissions()
        Log.d(TAG, "[BT] requestBluetoothPermissions result: granted=$granted")
        val result = JSObject()
        result.put("granted", granted)
        call.resolve(result)
    }

    @PluginMethod
    fun getPairedDevices(call: PluginCall) {
        if (!hasBluetoothPermissions()) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                requestPermissionForAliases(arrayOf("bluetoothConnect", "bluetoothScan"), call, "pairedDevicesCallback")
            } else {
                call.reject("Bluetooth install-time permission missing")
            }
            return
        }

        val adapter = bluetoothAdapter
        if (adapter == null) {
            call.reject("Bluetooth adapter unavailable")
            return
        }

        if (!adapter.isEnabled) {
            call.reject("Bluetooth is disabled")
            return
        }

        try {
            val devicesArray = JSONArray()
            adapter.bondedDevices?.forEach { device ->
                val obj = JSObject()
                obj.put("name", device.name ?: "Unknown")
                obj.put("address", device.address)
                obj.put("type", device.type)
                obj.put("bonded", true)
                devicesArray.put(obj)
            }

            Log.d(TAG, "[BT] Found ${devicesArray.length()} paired devices")

            val result = JSObject()
            result.put("devices", devicesArray)
            call.resolve(result)
        } catch (e: SecurityException) {
            call.reject("Bluetooth permission denied", e)
        }
    }

    @PermissionCallback
    private fun pairedDevicesCallback(call: PluginCall) {
        if (hasBluetoothPermissions()) {
            getPairedDevices(call)
        } else {
            call.reject("Bluetooth permissions not granted")
        }
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        connectToDevice(call, insecure = false, role = call.getString("role") ?: "scale")
    }

    @PluginMethod
    fun connectInsecure(call: PluginCall) {
        connectToDevice(call, insecure = true, role = call.getString("role") ?: "printer")
    }

    @PluginMethod
    fun connectScale(call: PluginCall) {
        connectToDevice(call, insecure = false, role = "scale")
    }

    @PluginMethod
    fun connectPrinter(call: PluginCall) {
        connectToDevice(call, insecure = false, role = "printer")
    }

    @PluginMethod
    fun connectPrinterInsecure(call: PluginCall) {
        connectToDevice(call, insecure = true, role = "printer")
    }

    private fun connectToDevice(call: PluginCall, insecure: Boolean, role: String) {
        val address = call.getString("address")
        if (address.isNullOrBlank()) {
            call.reject("Device address is required")
            return
        }

        val existing = connections[role]
        if (existing?.socket?.isConnected == true && existing.device?.address == address) {
            Log.d(TAG, "[BT][$role] Already connected to $address — skipping duplicate connect")
            val result = JSObject()
            result.put("connected", true)
            result.put("name", existing.device?.name ?: "Unknown")
            result.put("address", address)
            result.put("role", role)
            call.resolve(result)
            return
        }

        if (!pluginConnectingRoles.add(role)) {
            Log.w(TAG, "[BT][$role] Connection attempt already in progress for $role — ignoring concurrent duplicate request")
            call.reject("Connection attempt already in progress")
            return
        }

        val adapter = bluetoothAdapter ?: BluetoothAdapter.getDefaultAdapter()
        bluetoothAdapter = adapter
        if (adapter == null) {
            pluginConnectingRoles.remove(role)
            call.reject("Bluetooth adapter unavailable")
            return
        }

        if (!adapter.isEnabled) {
            pluginConnectingRoles.remove(role)
            call.reject("Bluetooth is disabled")
            return
        }

        if (!hasBluetoothPermissions()) {
            pluginConnectingRoles.remove(role)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                requestPermissionForAliases(arrayOf("bluetoothConnect", "bluetoothScan"), call, if (insecure) "connectInsecureCallback" else "connectCallback")
            } else {
                call.reject("Bluetooth install-time permission missing")
            }
            return
        }

        scope.launch {
            try {
                // Cancel discovery before connecting to prevent RFCOMM socket drop/instability
                try {
                    if (adapter.isDiscovering) {
                        adapter.cancelDiscovery()
                        Log.d(TAG, "[BT][$role] Canceled active Bluetooth discovery before socket connect")
                    }
                } catch (e: SecurityException) {
                    Log.w(TAG, "[BT][$role] Could not cancel discovery: ${e.message}")
                }

                // Disconnect only this role. Scale and printer must not evict each other.
                disconnectRole(role, notify = false)

                val device = adapter.getRemoteDevice(address)

                Log.d(TAG, "[BT][$role] Connecting (${if (insecure) "insecure" else "secure"}) to ${device.name} ($address)")

                val socket = connectSocketWithFallback(device, insecure)

                val connection = connections.getOrPut(role) { RoleConnection() }
                connection.socket = socket
                connection.device = device
                connection.inputStream = socket.inputStream

                // Start reading data
                startReading(role)

                val result = JSObject()
                result.put("connected", true)
                result.put("name", device.name)
                result.put("address", device.address)
                result.put("insecure", insecure)
                result.put("role", role)

                withContext(Dispatchers.Main) {
                    call.resolve(result)
                }

                Log.d(TAG, "[BT][$role] Connected successfully to ${device.name}")

            } catch (e: IOException) {
                Log.e(TAG, "[BT][$role] Connection failed: ${e.message}", e)
                
                // v2.11.16: Auto-fallback to insecure if secure fails
                if (!insecure) {
                    Log.d(TAG, "[BT][$role] Secure connection failed, attempting insecure fallback...")
                    withContext(Dispatchers.Main) {
                        connectToDevice(call, insecure = true, role = role)
                    }
                } else {
                    withContext(Dispatchers.Main) {
                        call.reject("Connection failed: ${e.message}")
                    }
                }
            } catch (e: SecurityException) {
                Log.e(TAG, "[BT][$role] Bluetooth permission denied: ${e.message}", e)
                withContext(Dispatchers.Main) {
                    call.reject("Bluetooth permission denied: ${e.message}")
                }
            } catch (e: IllegalArgumentException) {
                Log.e(TAG, "[BT][$role] Invalid device address: $address", e)
                withContext(Dispatchers.Main) {
                    call.reject("Invalid Bluetooth address: $address")
                }
            } finally {
                pluginConnectingRoles.remove(role)
            }
        }
    }

    @PermissionCallback
    private fun connectCallback(call: PluginCall) {
        if (hasBluetoothPermissions()) {
            connectToDevice(call, insecure = false, role = call.getString("role") ?: "scale")
        } else {
            call.reject("Bluetooth permissions not granted")
        }
    }

    @PermissionCallback
    private fun connectInsecureCallback(call: PluginCall) {
        if (hasBluetoothPermissions()) {
            connectToDevice(call, insecure = true, role = call.getString("role") ?: "printer")
        } else {
            call.reject("Bluetooth permissions not granted")
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        val role = call.getString("role")
        if (role == "scale" || role == "printer") {
            disconnectRole(role, notify = true)
        } else {
            disconnectRole("scale", notify = true)
            disconnectRole("printer", notify = true)
        }

        Log.d(TAG, "[BT] Disconnected (role=${role ?: "all"})")

        val result = JSObject()
        result.put("disconnected", true)
        call.resolve(result)
    }

    /** Internal disconnect (no PluginCall). Used from handleOnDestroy. */
    private fun disconnectAllInternal() {
        disconnectRole("scale", notify = true)
        disconnectRole("printer", notify = true)
        Log.d(TAG, "[BT] Disconnected (internal, all roles)")
    }

    private suspend fun connectSocketWithFallback(device: BluetoothDevice, insecure: Boolean): BluetoothSocket = pluginConnectMutex.withLock {
        delay(200)

        val first = if (insecure) {
            device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
        } else {
            device.createRfcommSocketToServiceRecord(SPP_UUID)
        }

        return try {
            first.connect()
            first
        } catch (firstError: IOException) {
            try { first.close() } catch (_: IOException) {}

            val msg = firstError.message ?: ""
            // Fail fast only if remote device explicitly refuses connection; allow SDP timeout ("socket might closed or timeout") to try fallbacks (critical for HC-06 / scales)
            if (msg.contains("Connection refused", ignoreCase = true)) {
                Log.w(TAG, "[BT] Primary connect failed due to connection refused (${firstError.message}); skipping secondary fallbacks")
                throw firstError
            }

            Log.w(TAG, "[BT] Secure connect failed (${firstError.message}), trying insecure fallback...")
            val fallback = try {
                device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
            } catch (e: Throwable) { null }

            if (fallback != null) {
                try {
                    fallback.connect()
                    return@withLock fallback
                } catch (fallbackError: IOException) {
                    try { fallback.close() } catch (_: IOException) {}
                    Log.w(TAG, "[BT] Insecure connect failed (${fallbackError.message}), trying reflection port 1 fallback...")
                }
            }

            // Fallback: Reflection createRfcommSocket(1) for RFCOMM channel 1 direct socket
            var reflectionSocket: BluetoothSocket? = null
            try {
                val m = device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
                reflectionSocket = m.invoke(device, 1) as BluetoothSocket
                reflectionSocket.connect()
                reflectionSocket
            } catch (reflectionError: Throwable) {
                try { reflectionSocket?.close() } catch (_: Throwable) {}
                Log.e(TAG, "[BT] Reflection fallback failed: ${reflectionError.message}")
                throw firstError
            }
        }
    }


    @PluginMethod
    fun isConnected(call: PluginCall) {
        val role = call.getString("role")
        val connection = if (role == "scale" || role == "printer") connections[role] else null
        val result = JSObject()
        result.put("connected", connection?.socket?.isConnected == true || (role == null && connections.values.any { it.socket?.isConnected == true }))
        if (role == "scale" || role == "printer") result.put("role", role)
        connection?.device?.let { device ->
            result.put("name", device.name)
            result.put("address", device.address)
        }
        call.resolve(result)
    }

    @PluginMethod
    fun write(call: PluginCall) {
        val data = call.getString("data")
        val role = call.getString("role") ?: "scale"
        if (data.isNullOrBlank()) {
            call.reject("Data is required")
            return
        }

        val socket = connections[role]?.socket
        if (socket == null || !socket.isConnected) {
            call.reject("$role not connected")
            return
        }

        scope.launch {
            try {
                socket.outputStream.write(data.toByteArray())
                socket.outputStream.flush()

                withContext(Dispatchers.Main) {
                    val result = JSObject()
                    result.put("success", true)
                    call.resolve(result)
                }
            } catch (e: IOException) {
                Log.e(TAG, "[BT][$role] Write failed: ${e.message}")
                handleRoleConnectionLost(role, e.message ?: "Write failed")
                withContext(Dispatchers.Main) {
                    call.reject("Write failed: ${e.message}")
                }
            }
        }
    }

    @PluginMethod
    fun writePrinter(call: PluginCall) {
        writeWithRole(call, "printer")
    }

    @PluginMethod
    fun writeScale(call: PluginCall) {
        writeWithRole(call, "scale")
    }

    private fun writeWithRole(call: PluginCall, role: String) {
        val data = call.getString("data")
        if (data.isNullOrBlank()) {
            call.reject("Data is required")
            return
        }
        val socket = connections[role]?.socket
        if (socket == null || !socket.isConnected) {
            call.reject("$role not connected")
            return
        }
        scope.launch {
            try {
                socket.outputStream.write(data.toByteArray())
                socket.outputStream.flush()
                withContext(Dispatchers.Main) {
                    val result = JSObject()
                    result.put("success", true)
                    result.put("role", role)
                    call.resolve(result)
                }
            } catch (e: IOException) {
                Log.e(TAG, "[BT][$role] Write failed: ${e.message}", e)
                handleRoleConnectionLost(role, e.message ?: "Write failed")
                withContext(Dispatchers.Main) {
                    call.reject("Write failed: ${e.message}")
                }
            }
        }
    }

    private fun startReading(role: String) {
        val connection = connections.getOrPut(role) { RoleConnection() }
        connection.readJob?.cancel()
        connection.readJob = scope.launch {
            val buffer = ByteArray(1024)
            val stream = connection.inputStream ?: return@launch

            while (isActive && connection.socket?.isConnected == true) {
                try {
                    val bytes = stream.read(buffer)
                    if (bytes > 0) {
                        val data = String(buffer, 0, bytes, Charsets.ISO_8859_1)
                        Log.d(TAG, "[BT][$role] Read $bytes bytes: '$data'")
                        // v2.12.99: Emit directly on Dispatchers.IO background thread to eliminate Dispatchers.Main
                        // queue lag when streaming high-frequency scale data (e.g. 20-50 Hz).
                        val event = JSObject()
                        event.put("data", data)
                        event.put("role", role)
                        event.put("address", connection.device?.address)
                        notifyListeners("dataReceived", event)
                    } else if (bytes < 0) {
                        val reason = "bt socket closed, read return: $bytes"
                        Log.e(TAG, "[BT][$role] Read error: $reason")
                        handleRoleConnectionLost(role, reason)
                        break
                    }
                } catch (e: IOException) {
                    if (isActive) {
                        Log.e(TAG, "[BT][$role] Read error: ${e.message}")
                        handleRoleConnectionLost(role, e.message ?: "Read error")
                        break
                    }
                }
            }
        }
    }

    private suspend fun handleRoleConnectionLost(role: String, error: String) {
        val connection = connections.getOrPut(role) { RoleConnection() }
        val address = connection.device?.address
        if (connection.socket == null && connection.inputStream == null && connection.device == null) {
            return
        }
        connection.readJob?.cancel()
        connection.readJob = null

        val socketToClose = connection.socket
        val streamToClose = connection.inputStream
        connection.inputStream = null
        connection.socket = null
        connection.device = null

        try { streamToClose?.close() } catch (_: Throwable) {}
        try { socketToClose?.close() } catch (_: Throwable) {}

        withContext(Dispatchers.Main) {
            val event = JSObject()
            event.put("error", error)
            event.put("role", role)
            event.put("address", address)
            notifyListeners("connectionLost", event)
            val state = JSObject()
            state.put("connected", false)
            state.put("role", role)
            state.put("address", address)
            state.put("error", error)
            notifyListeners("connectionStateChanged", state)
        }
    }

    private fun disconnectRole(role: String, notify: Boolean) {
        val connection = connections.getOrPut(role) { RoleConnection() }
        val address = connection.device?.address
        connection.readJob?.cancel()
        connection.readJob = null

        val socketToClose = connection.socket
        val streamToClose = connection.inputStream
        connection.inputStream = null
        connection.socket = null
        connection.device = null

        try { streamToClose?.close() } catch (_: Throwable) {}
        try { socketToClose?.close() } catch (_: Throwable) {}

        if (notify) {
            val state = JSObject()
            state.put("connected", false)
            state.put("role", role)
            state.put("address", address)
            notifyListeners("connectionStateChanged", state)
        }
    }

    private fun hasBluetoothPermissions(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            ActivityCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED &&
            ActivityCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    private var bluetoothReceiverRegistered = false
    private val bluetoothReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            val action = intent?.action ?: return
            when (action) {
                BluetoothAdapter.ACTION_STATE_CHANGED -> {
                    val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
                    Log.d(TAG, "[BT] BroadcastReceiver ACTION_STATE_CHANGED: state=$state")
                    if (state == BluetoothAdapter.STATE_TURNING_OFF || state == BluetoothAdapter.STATE_OFF) {
                        Log.w(TAG, "[BT] Bluetooth adapter turning off or off — disconnecting all roles")
                        disconnectRole("scale", notify = true)
                        disconnectRole("printer", notify = true)
                        val event = JSObject()
                        event.put("enabled", false)
                        event.put("state", state)
                        notifyListeners("adapterStateChanged", event)
                    } else if (state == BluetoothAdapter.STATE_ON) {
                        Log.i(TAG, "[BT] Bluetooth adapter turned ON — notifying listeners")
                        val event = JSObject()
                        event.put("enabled", true)
                        event.put("state", state)
                        notifyListeners("adapterStateChanged", event)
                    }
                }
                BluetoothDevice.ACTION_ACL_DISCONNECTED -> {
                    val device: BluetoothDevice? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                    } else {
                        @Suppress("DEPRECATION")
                        intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                    }
                    val address = device?.address
                    Log.d(TAG, "[BT] BroadcastReceiver ACTION_ACL_DISCONNECTED: device=${device?.name} ($address)")
                    if (address != null) {
                        connections.forEach { (role, conn) ->
                            if (conn.device?.address == address) {
                                Log.w(TAG, "[BT][$role] Device ACL disconnected ($address)")
                                disconnectRole(role, notify = true)
                            }
                        }
                    }
                }
            }
        }
    }

    private fun registerBluetoothReceiver() {
        if (bluetoothReceiverRegistered) return
        try {
            val filter = IntentFilter().apply {
                addAction(BluetoothAdapter.ACTION_STATE_CHANGED)
                addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
            }
            context.registerReceiver(bluetoothReceiver, filter)
            bluetoothReceiverRegistered = true
            Log.d(TAG, "[BT] Registered Bluetooth state/ACL BroadcastReceiver")
        } catch (t: Throwable) {
            Log.e(TAG, "[BT] Failed to register Bluetooth BroadcastReceiver: ${t.message}")
        }
    }

    private fun unregisterBluetoothReceiver() {
        if (!bluetoothReceiverRegistered) return
        try {
            context.unregisterReceiver(bluetoothReceiver)
            bluetoothReceiverRegistered = false
        } catch (_: Throwable) {}
    }

    override fun handleOnDestroy() {
        unregisterBluetoothReceiver()
        disconnectAllInternal()
        scope.cancel()
        super.handleOnDestroy()
    }

}
