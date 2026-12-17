package vn.remoteview

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Point
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.min

/**
 * Dich vu Tro nang: bien lenh tu may dieu khien thanh thao tac cham/vuot that tren man hinh.
 * Nguoi dung phai tu bat trong Cai dat > Tro nang > RemoteView.
 */
class ControlService : AccessibilityService() {

    companion object {
        @Volatile var instance: ControlService? = null
            private set
        val isEnabled get() = instance != null
    }

    private val main = Handler(Looper.getMainLooper())

    // Cu chi dang ve (tu luc ngon tay/chuot nhan xuong den khi nha)
    private var downAt = 0L
    private val points = ArrayList<Point>()

    // Gom cac lenh cuon cho do giat
    private var wheelAcc = 0f
    private var wheelX = 0.5f
    private var wheelY = 0.5f
    private val wheelFlush = Runnable { flushWheel() }

    override fun onServiceConnected() { instance = this }
    override fun onDestroy() { instance = null; super.onDestroy() }
    override fun onUnbind(intent: android.content.Intent?): Boolean { instance = null; return super.onUnbind(intent) }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}

    /** Kich thuoc that cua man hinh (tinh ca thanh trang thai, thanh dieu huong). */
    private fun screenSize(): Point {
        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.currentWindowMetrics.bounds
            Point(b.width(), b.height())
        } else {
            val p = Point()
            @Suppress("DEPRECATION") wm.defaultDisplay.getRealSize(p)
            p
        }
    }

    private fun toPx(x: Double, y: Double): Point {
        val s = screenSize()
        return Point(
            (x.coerceIn(0.0, 1.0) * (s.x - 1)).toInt(),
            (y.coerceIn(0.0, 1.0) * (s.y - 1)).toInt(),
        )
    }

    /** Goi tu HostService (luong chinh). */
    fun handle(m: JSONObject) {
        when (m.optString("t")) {
            "pd" -> {
                points.clear()
                points += toPx(m.optDouble("x"), m.optDouble("y"))
                downAt = SystemClock.uptimeMillis()
            }
            "pm" -> if (downAt != 0L) {
                val p = toPx(m.optDouble("x"), m.optDouble("y"))
                val last = points.last()
                if (abs(p.x - last.x) + abs(p.y - last.y) >= 4) points += p
            }
            "pu" -> if (downAt != 0L) {
                points += toPx(m.optDouble("x"), m.optDouble("y"))
                dispatchStroke(SystemClock.uptimeMillis() - downAt)
                downAt = 0L
            }
            "wheel" -> {
                wheelX = m.optDouble("x", 0.5).toFloat()
                wheelY = m.optDouble("y", 0.5).toFloat()
                wheelAcc += m.optDouble("dy", 0.0).toFloat()
                main.removeCallbacks(wheelFlush)
                main.postDelayed(wheelFlush, 90)
            }
            "nav" -> when (m.optString("a")) {
                "back" -> performGlobalAction(GLOBAL_ACTION_BACK)
                "home" -> performGlobalAction(GLOBAL_ACTION_HOME)
                "recents" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
                "notifications" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
                "lock" -> if (Build.VERSION.SDK_INT >= 28) performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
            }
            "text" -> insertText(m.optString("text"))
            "key" -> if (m.optBoolean("down", true)) onKey(m.optString("key"))
        }
    }

    private fun dispatchStroke(elapsed: Long) {
        if (points.isEmpty()) return
        val first = points.first()
        val moved = points.maxOf { hypot((it.x - first.x).toDouble(), (it.y - first.y).toDouble()) }
        val path = Path().apply { moveTo(first.x.toFloat(), first.y.toFloat()) }
        val duration: Long
        if (moved < 20) {
            // Cham hoac giu lau
            path.lineTo(first.x.toFloat() + 1, first.y.toFloat())
            duration = if (elapsed >= 450) elapsed.coerceIn(500, 3000) else 40
        } else {
            // Vuot / keo: lay toi da ~60 diem de path khong qua dai
            val step = maxOf(1, points.size / 60)
            for (i in step until points.size step step) path.lineTo(points[i].x.toFloat(), points[i].y.toFloat())
            val last = points.last()
            path.lineTo(last.x.toFloat(), last.y.toFloat())
            duration = elapsed.coerceIn(80, 4000)
        }
        val g = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, duration))
            .build()
        dispatchGesture(g, null, null)
    }

    private fun flushWheel() {
        val dy = wheelAcc
        wheelAcc = 0f
        if (abs(dy) < 1) return
        val s = screenSize()
        val x = wheelX * s.x
        val y0 = (wheelY * s.y).coerceIn(s.y * 0.2f, s.y * 0.8f)
        // Cuon xuong (dy > 0) = vuot ngon tay len
        val dist = min(s.y * 0.45f, abs(dy) * 2.2f) * (if (dy > 0) -1 else 1)
        val y1 = (y0 + dist).coerceIn(1f, s.y - 2f)
        val path = Path().apply { moveTo(x, y0); lineTo(x, y1) }
        dispatchGesture(
            GestureDescription.Builder()
                .addStroke(GestureDescription.StrokeDescription(path, 0, 220))
                .build(), null, null
        )
    }

    // ---------------- Go chu ----------------
    private fun focusedInput(): AccessibilityNodeInfo? =
        rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }

    private fun currentText(n: AccessibilityNodeInfo): String {
        if (Build.VERSION.SDK_INT >= 26 && n.isShowingHintText) return ""
        return n.text?.toString() ?: ""
    }

    private fun setText(n: AccessibilityNodeInfo, text: String, cursor: Int) {
        n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        })
        setCursor(n, cursor, text.length)
    }

    private fun setCursor(n: AccessibilityNodeInfo, cursor: Int, len: Int) {
        val c = cursor.coerceIn(0, len)
        n.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, c)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, c)
        })
    }

    private fun selection(n: AccessibilityNodeInfo, len: Int): Pair<Int, Int> {
        var s = n.textSelectionStart
        var e = n.textSelectionEnd
        if (s < 0 || e < 0 || s > len || e > len) { s = len; e = len }
        return min(s, e) to maxOf(s, e)
    }

    private fun insertText(t: String) {
        if (t.isEmpty()) return
        val n = focusedInput() ?: return
        val cur = currentText(n)
        val (s, e) = selection(n, cur.length)
        setText(n, cur.substring(0, s) + t + cur.substring(e), s + t.length)
    }

    private fun onKey(key: String) {
        when (key) {
            "Escape" -> { performGlobalAction(GLOBAL_ACTION_BACK); return }
        }
        val n = focusedInput() ?: return
        val cur = currentText(n)
        val (s, e) = selection(n, cur.length)
        when (key) {
            "Backspace" -> when {
                s != e -> setText(n, cur.substring(0, s) + cur.substring(e), s)
                s > 0 -> {
                    // xoa ca cap ky tu UTF-16 (emoji) neu co
                    val back = if (s >= 2 && Character.isSurrogatePair(cur[s - 2], cur[s - 1])) 2 else 1
                    setText(n, cur.substring(0, s - back) + cur.substring(s), s - back)
                }
            }
            "Delete" -> if (s != e) setText(n, cur.substring(0, s) + cur.substring(e), s)
                else if (s < cur.length) setText(n, cur.substring(0, s) + cur.substring(s + 1), s)
            "Enter" -> {
                if (Build.VERSION.SDK_INT >= 30 &&
                    n.actionList.any { it.id == android.R.id.accessibilityActionImeEnter }
                ) {
                    n.performAction(android.R.id.accessibilityActionImeEnter)
                } else if (n.isMultiLine) {
                    setText(n, cur.substring(0, s) + "\n" + cur.substring(e), s + 1)
                }
            }
            "ArrowLeft" -> setCursor(n, s - 1, cur.length)
            "ArrowRight" -> setCursor(n, e + 1, cur.length)
            "Home" -> setCursor(n, 0, cur.length)
            "End" -> setCursor(n, cur.length, cur.length)
        }
    }
}
