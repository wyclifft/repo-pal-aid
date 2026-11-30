package app.delicoop101.database

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceDatabaseNameTest {
    @Test
    fun usesTheAssignedDeviceCodeForTheOnlyDatabaseName() {
        assertEquals("delicoop101_database_BA01", DeviceDatabaseName.databaseName(" ba01 "))
    }

    @Test
    fun refusesToCreateAFallbackDatabaseWithoutAnAssignedCode() {
        assertTrue(runCatching { DeviceDatabaseName.databaseName("   ") }.isFailure)
        assertTrue(runCatching { DeviceDatabaseName.databaseName(null) }.isFailure)
    }
}