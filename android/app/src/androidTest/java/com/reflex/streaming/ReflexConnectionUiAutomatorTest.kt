package com.reflex.streaming

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.regex.Pattern

@RunWith(AndroidJUnit4::class)
class ReflexConnectionUiAutomatorTest {
    @Test
    fun signsInSelectsDesktopHostAndReceivesWebRtcStream() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val arguments = InstrumentationRegistry.getArguments()
        val serverUrl = arguments.getString("serverUrl") ?: error("Pass serverUrl to the instrumentation test.")
        val username = arguments.getString("username") ?: error("Pass username to the instrumentation test.")
        val password = arguments.getString("password") ?: error("Pass password to the instrumentation test.")
        val hostName = arguments.getString("hostName") ?: error("Pass hostName to the instrumentation test.")
        val device = UiDevice.getInstance(instrumentation)

        device.pressHome()
        val launchIntent = instrumentation.targetContext.packageManager
            .getLaunchIntentForPackage("com.reflex.streaming")
            ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ?: error("Reflex launcher activity was not found.")
        instrumentation.targetContext.startActivity(launchIntent)

        assertTrue("The login screen did not open.", device.wait(Until.hasObject(By.text("登录 Reflex")), 15_000))
        val fields = waitForFields(device, 10_000)
        fields[0].setText(serverUrl)
        fields[1].setText(username)
        fields[2].setText(password)
        device.findObject(By.text("登录")).click()

        assertTrue(
            "The desktop host did not appear after login.",
            device.wait(Until.hasObject(By.textContains(hostName)), 45_000)
        )
        val hostLabel = device.findObject(By.textContains(hostName))
            ?: error("The selected test host was not found.")
        val hostCenterY = hostLabel.visibleBounds.centerY()
        val connectLabels = device.findObjects(By.text("连接"))
        val connectLabel = connectLabels.minByOrNull { kotlin.math.abs(it.visibleBounds.centerY() - hostCenterY) }
            ?: error("No Connect button was exposed for the selected test host.")
        device.click(connectLabel.visibleBounds.centerX(), connectLabel.visibleBounds.centerY())
        assertTrue(
            "The Android connection request did not enter media setup.",
            waitForText(device, listOf("建立媒体连接", "已连接"), 30_000)
        )
        assertTrue(
            "WebRTC did not connect to the same-account host.",
            device.wait(Until.hasObject(By.text("已连接")), 90_000)
        )
        val statsToggle = device.wait(Until.findObject(By.text("统计")), 10_000)
            ?: error("The fullscreen stats toggle did not appear.")
        statsToggle.click()
        val videoMetrics = By.text(Pattern.compile("\\d+×\\d+.*\\d+ FPS.*\\d+[.,]\\d+ Mbps"))
        val pathMetrics = By.text(Pattern.compile("(直连|TURN 中继).*\\d+ ms RTT"))
        assertTrue("The viewer did not show measured video stats.", device.wait(Until.hasObject(videoMetrics), 20_000))
        assertTrue("The viewer did not show the connection path and RTT.", device.wait(Until.hasObject(pathMetrics), 10_000))
        val hideStats = device.wait(Until.findObject(By.text("统计")), 5_000)
            ?: error("The control for closing fullscreen stats did not appear.")
        hideStats.click()
        assertTrue("The stats panel did not close.", device.wait(Until.gone(videoMetrics), 5_000))
    }

    private fun waitForFields(device: UiDevice, timeoutMs: Long): List<UiObject2> {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val fields = device.findObjects(By.clazz("android.widget.EditText"))
            if (fields.size >= 3) return fields
            device.waitForIdle()
        }
        error("The login screen did not expose its server, username, and password fields.")
    }

    private fun waitForText(device: UiDevice, textValues: List<String>, timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (textValues.any { device.hasObject(By.text(it)) }) return true
            device.waitForIdle()
        }
        return false
    }
}
