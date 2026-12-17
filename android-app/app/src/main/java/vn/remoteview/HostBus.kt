package vn.remoteview

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.security.SecureRandom

/** Trang thai cua che do "cho phep dieu khien", chia se giua HostService va MainActivity. */
data class HostState(
    val running: Boolean = false,
    val online: Boolean = false,
    val id: String? = null,
    val password: String = "",
    val peerName: String? = null,
    val error: String? = null,
    val autoAccept: Boolean = false,
)

/** Yeu cau ket noi dang cho nguoi dung tra loi. */
data class PendingRequest(val sid: String, val from: String, val ip: String)

object HostBus {
    private val main = Handler(Looper.getMainLooper())
    private val listeners = mutableSetOf<(HostState) -> Unit>()
    private val requestListeners = mutableSetOf<(PendingRequest?) -> Unit>()

    var state = HostState()
        private set
    var pending: PendingRequest? = null
        private set

    fun update(f: (HostState) -> HostState) = main.post {
        state = f(state)
        listeners.forEach { it(state) }
    }

    fun setPending(r: PendingRequest?) = main.post {
        pending = r
        requestListeners.forEach { it(r) }
    }

    fun listen(l: (HostState) -> Unit) { listeners += l; l(state) }
    fun unlisten(l: (HostState) -> Unit) { listeners -= l }
    fun listenRequests(l: (PendingRequest?) -> Unit) { requestListeners += l; l(pending) }
    fun unlistenRequests(l: (PendingRequest?) -> Unit) { requestListeners -= l }
}

object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("rv", Context.MODE_PRIVATE)
    fun server(c: Context): String = sp(c).getString("server", "http://192.168.1.10:8080")!!
    fun setServer(c: Context, v: String) = sp(c).edit().putString("server", v.trim()).apply()
    fun hostId(c: Context): String? = sp(c).getString("id", null)
    fun setHostId(c: Context, v: String) = sp(c).edit().putString("id", v).apply()
    fun autoAccept(c: Context): Boolean = sp(c).getBoolean("auto", false)
    fun setAutoAccept(c: Context, v: Boolean) = sp(c).edit().putBoolean("auto", v).apply()

    fun randomPassword(): String {
        val chars = "abcdefghjkmnpqrstuvwxyz23456789"
        val r = SecureRandom()
        return (1..6).map { chars[r.nextInt(chars.length)] }.joinToString("")
    }

    fun wsUrl(server: String): String {
        val s = server.trim().trimEnd('/')
        return when {
            s.startsWith("https://") -> "wss://" + s.removePrefix("https://").substringBefore('/') + "/ws"
            s.startsWith("http://") -> "ws://" + s.removePrefix("http://").substringBefore('/') + "/ws"
            else -> "ws://" + s.substringBefore('/') + "/ws"
        }
    }

    fun formatId(id: String?) = id?.chunked(3)?.joinToString(" ") ?: "— — —"
}
