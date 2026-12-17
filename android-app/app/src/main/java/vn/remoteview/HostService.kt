package vn.remoteview

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Point
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.*
import java.nio.ByteBuffer
import java.util.concurrent.TimeUnit

/**
 * Dich vu chay nen: quay man hinh, giu ket noi toi may chu, gui hinh qua WebRTC
 * va chuyen lenh dieu khien sang ControlService.
 */
class HostService : Service() {

    companion object {
        const val ACTION_START = "vn.remoteview.START"
        const val ACTION_STOP = "vn.remoteview.STOP"
        const val ACTION_ACCEPT = "vn.remoteview.ACCEPT"
        const val ACTION_REJECT = "vn.remoteview.REJECT"
        const val ACTION_KICK = "vn.remoteview.KICK"
        const val ACTION_NEW_PASSWORD = "vn.remoteview.NEW_PW"
        const val ACTION_SET_AUTO = "vn.remoteview.SET_AUTO"
        const val EXTRA_BOOL = "bool"
        const val EXTRA_DATA = "data"
        const val EXTRA_SID = "sid"

        private const val CH_HOST = "host"
        private const val CH_REQ = "request"
        private const val NOTIF_HOST = 1
        private const val NOTIF_REQ = 2
        private const val MAX_SIDE = 1280   // canh dai cua hinh gui di (px)
        private const val FPS = 30
        private const val KEEP_ALIVE_MS = 4 * 60 * 1000L

        fun send(c: Context, action: String, sid: String? = null, bool: Boolean = false) {
            c.startService(Intent(c, HostService::class.java).setAction(action)
                .putExtra(EXTRA_SID, sid).putExtra(EXTRA_BOOL, bool))
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder().pingInterval(20, TimeUnit.SECONDS).build()

    private var ws: WebSocket? = null
    private var retry = 0
    private var stopped = false
    private var password = Prefs.randomPassword()
    private var hostId: String? = null

    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var capturer: ScreenCapturerAndroid? = null
    private var textureHelper: SurfaceTextureHelper? = null
    private var videoSource: VideoSource? = null
    private var track: VideoTrack? = null

    private var pc: PeerConnection? = null
    private var dc: DataChannel? = null
    private var sid: String? = null
    private var peerName: String? = null
    private var pendingCandidates = mutableListOf<IceCandidate>()
    // Gui tin nhan dinh ky de giu may chu mien phi (Render) khong "ngu"
    private val keepAlive: Runnable = object : Runnable {
        override fun run() {
            if (ws == null) return
            sendWs(JSONObject().put("type", "ping"))
            main.postDelayed(this, KEEP_ALIVE_MS)
        }
    }
    private val requestTimeout = Runnable { HostBus.pending?.let { reply(it.sid, false) } }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                if (capturer != null) return START_NOT_STICKY // da chay
                val data: Intent? = if (Build.VERSION.SDK_INT >= 33)
                    intent.getParcelableExtra(EXTRA_DATA, Intent::class.java)
                else @Suppress("DEPRECATION") intent.getParcelableExtra(EXTRA_DATA)
                if (data == null) { stopSelf(); return START_NOT_STICKY }
                createChannels()
                // Android 14: phai startForeground TRUOC khi tao MediaProjection
                ServiceCompat.startForeground(
                    this, NOTIF_HOST, hostNotification(),
                    if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0
                )
                startCapture(data)
                stopped = false
                hostId = Prefs.hostId(this)
                HostBus.update { HostState(running = true, password = password, id = hostId, autoAccept = Prefs.autoAccept(this)) }
                connectWs()
            }
            ACTION_STOP -> stopSelf()
            ACTION_ACCEPT -> intent.getStringExtra(EXTRA_SID)?.let { reply(it, true) }
            ACTION_REJECT -> intent.getStringExtra(EXTRA_SID)?.let { reply(it, false) }
            ACTION_KICK -> hangup()
            ACTION_NEW_PASSWORD -> {
                password = Prefs.randomPassword()
                sendWs(JSONObject().put("type", "set_password").put("password", password))
                HostBus.update { it.copy(password = password) }
            }
            ACTION_SET_AUTO -> {
                val on = intent.getBooleanExtra(EXTRA_BOOL, false)
                Prefs.setAutoAccept(this, on)
                HostBus.update { it.copy(autoAccept = on) }
                updateHostNotification()
            }
        }
        return START_NOT_STICKY
    }

    // ---------------- Quay man hinh ----------------
    private fun captureSize(): Point {
        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        val (w, h) = if (Build.VERSION.SDK_INT >= 30) {
            val b = wm.currentWindowMetrics.bounds; b.width() to b.height()
        } else {
            val p = Point(); @Suppress("DEPRECATION") wm.defaultDisplay.getRealSize(p); p.x to p.y
        }
        val k = minOf(1.0, MAX_SIDE.toDouble() / maxOf(w, h))
        return Point(((w * k).toInt() / 2) * 2, ((h * k).toInt() / 2) * 2)
    }

    private fun startCapture(data: Intent) {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(applicationContext).createInitializationOptions()
        )
        val egl = EglBase.create().also { this.egl = it }
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()

        val cap = ScreenCapturerAndroid(data, object : MediaProjection.Callback() {
            override fun onStop() {
                // Nguoi dung tat chia se tu thanh thong bao he thong
                main.post { stopSelf() }
            }
        })
        capturer = cap
        textureHelper = SurfaceTextureHelper.create("ScreenCapture", egl.eglBaseContext)
        val src = factory!!.createVideoSource(true).also { videoSource = it }
        cap.initialize(textureHelper, applicationContext, src.capturerObserver)
        val s = captureSize()
        cap.startCapture(s.x, s.y, FPS)
        track = factory!!.createVideoTrack("screen", src)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // Xoay man hinh -> doi kich thuoc quay cho dung ty le
        main.postDelayed({
            val s = captureSize()
            capturer?.changeCaptureFormat(s.x, s.y, FPS)
        }, 300)
    }

    // ---------------- May chu ket noi ----------------
    private fun connectWs() {
        val url = Prefs.wsUrl(Prefs.server(this))
        val req = try { Request.Builder().url(url).build() } catch (e: Exception) {
            HostBus.update { it.copy(error = "Địa chỉ máy chủ không hợp lệ") }; return
        }
        ws = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                main.post {
                    retry = 0
                    main.removeCallbacks(keepAlive)
                    main.postDelayed(keepAlive, KEEP_ALIVE_MS)
                    sendWs(JSONObject()
                        .put("type", "register").put("platform", "android")
                        .put("id", hostId ?: JSONObject.NULL).put("password", password)
                        .put("name", "${Build.MANUFACTURER} ${Build.MODEL}"))
                }
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                main.post { if (webSocket === ws) onWsMessage(JSONObject(text)) }
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = onDrop(webSocket)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = onDrop(webSocket)
        })
    }

    private fun onDrop(socket: WebSocket) = main.post {
        if (socket !== ws) return@post
        ws = null
        main.removeCallbacks(keepAlive)
        endSession()
        HostBus.update { it.copy(online = false, error = if (stopped) null else "Mất kết nối máy chủ, đang thử lại…") }
        if (!stopped) {
            val delay = minOf(30_000L, 1000L shl minOf(retry++, 5))
            main.postDelayed({ if (!stopped && ws == null) connectWs() }, delay)
        }
    }

    private fun sendWs(o: JSONObject) { ws?.send(o.toString()) }

    private fun onWsMessage(m: JSONObject) {
        when (m.optString("type")) {
            "registered" -> {
                hostId = m.getString("id")
                Prefs.setHostId(this, hostId!!)
                HostBus.update { it.copy(online = true, id = hostId, error = null) }
                updateHostNotification()
            }
            "error" -> HostBus.update { it.copy(error = m.optString("message")) }
            "request" -> {
                val r = PendingRequest(m.getString("sid"), m.optString("from"), m.optString("ip"))
                HostBus.setPending(r)
                if (Prefs.autoAccept(this)) {
                    // Da chia se mat khau -> vao thang. Van hien dai bao "dang bi dieu khien".
                    reply(r.sid, true)
                } else {
                    showRequestNotification(r)
                    main.removeCallbacks(requestTimeout)
                    main.postDelayed(requestTimeout, 30_000)
                }
            }
            "start" -> if (m.optString("sid") == sid) startPeer(m.optJSONArray("iceServers") ?: JSONArray())
            "signal" -> if (m.optString("sid") == sid) onSignal(m.getJSONObject("data"))
            "hangup" -> if (m.optString("sid") == sid) endSession()
        }
    }

    private fun reply(reqSid: String, accept: Boolean) {
        main.removeCallbacks(requestTimeout)
        val r = HostBus.pending
        HostBus.setPending(null)
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIF_REQ)
        if (r == null || r.sid != reqSid) return
        sendWs(JSONObject().put("type", if (accept) "accept" else "reject").put("sid", reqSid))
        if (accept) {
            sid = reqSid
            peerName = r.from
            HostBus.update { it.copy(peerName = r.from) }
            updateHostNotification()
        }
    }

    // ---------------- WebRTC ----------------
    private fun parseIce(arr: JSONArray): List<PeerConnection.IceServer> = (0 until arr.length()).map { i ->
        val o = arr.getJSONObject(i)
        val urls = o.opt("urls").let { u ->
            if (u is JSONArray) (0 until u.length()).map { u.getString(it) } else listOf(u.toString())
        }
        PeerConnection.IceServer.builder(urls)
            .setUsername(o.optString("username", ""))
            .setPassword(o.optString("credential", ""))
            .createIceServer()
    }

    private fun startPeer(ice: JSONArray) {
        val f = factory ?: return
        val cfg = PeerConnection.RTCConfiguration(parseIce(ice)).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        val conn = f.createPeerConnection(cfg, object : PeerConnection.Observer {
            override fun onIceCandidate(c: IceCandidate) {
                main.post {
                    sendSignal(JSONObject().put("candidate", JSONObject()
                        .put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)))
                }
            }
            override fun onConnectionChange(state: PeerConnection.PeerConnectionState) {
                if (state == PeerConnection.PeerConnectionState.FAILED) main.post { hangup() }
            }
            override fun onSignalingChange(s: PeerConnection.SignalingState) {}
            override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) {}
            override fun onIceConnectionReceivingChange(b: Boolean) {}
            override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) {}
            override fun onAddStream(s: MediaStream) {}
            override fun onRemoveStream(s: MediaStream) {}
            override fun onDataChannel(d: DataChannel) {}
            override fun onRenegotiationNeeded() {}
            override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {}
        }) ?: return
        pc = conn

        val sender = conn.addTrack(track, listOf("screen"))
        try {
            val p = sender.parameters
            p.encodings.firstOrNull()?.apply {
                maxBitrateBps = 4_000_000
                maxFramerate = FPS
            }
            p.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
            sender.setParameters(p)
        } catch (_: Exception) {}

        val channel = conn.createDataChannel("control", DataChannel.Init().apply { ordered = true })
        dc = channel
        channel.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previous: Long) {}
            override fun onStateChange() {
                if (channel.state() == DataChannel.State.OPEN) {
                    val b = JSONObject().put("t", "hello").put("platform", "android").toString().toByteArray()
                    channel.send(DataChannel.Buffer(ByteBuffer.wrap(b), false))
                }
            }
            override fun onMessage(buffer: DataChannel.Buffer) {
                val bytes = ByteArray(buffer.data.remaining()).also { buffer.data.get(it) }
                val msg = try { JSONObject(String(bytes)) } catch (_: Exception) { return }
                main.post { ControlService.instance?.handle(msg) }
            }
        })

        conn.createOffer(object : SimpleSdp() {
            override fun onCreateSuccess(desc: SessionDescription) {
                conn.setLocalDescription(SimpleSdp(), desc)
                main.post {
                    sendSignal(JSONObject().put("sdp", JSONObject()
                        .put("type", desc.type.canonicalForm()).put("sdp", desc.description)))
                }
            }
        }, MediaConstraints())
    }

    private fun sendSignal(data: JSONObject) {
        val s = sid ?: return
        sendWs(JSONObject().put("type", "signal").put("sid", s).put("data", data))
    }

    private fun onSignal(data: JSONObject) {
        val conn = pc ?: return
        data.optJSONObject("sdp")?.let { sdp ->
            val desc = SessionDescription(
                SessionDescription.Type.fromCanonicalForm(sdp.getString("type")), sdp.getString("sdp"))
            conn.setRemoteDescription(object : SimpleSdp() {
                override fun onSetSuccess() {
                    main.post {
                        pendingCandidates.forEach { pc?.addIceCandidate(it) }
                        pendingCandidates.clear()
                    }
                }
            }, desc)
        }
        data.optJSONObject("candidate")?.let { c ->
            val cand = c.optString("candidate")
            if (cand.isEmpty()) return@let
            val ic = IceCandidate(c.optString("sdpMid"), c.optInt("sdpMLineIndex"), cand)
            if (conn.remoteDescription != null) conn.addIceCandidate(ic) else pendingCandidates += ic
        }
    }

    private fun hangup() {
        sid?.let { sendWs(JSONObject().put("type", "hangup").put("sid", it)) }
        endSession()
    }

    private fun endSession() {
        dc?.let { it.unregisterObserver(); it.close(); it.dispose() }
        pc?.dispose()  // dispose() dong ket noi va giai phong; track van giu de dung lai
        dc = null; pc = null; sid = null; peerName = null
        pendingCandidates.clear()
        if (stopped) return
        HostBus.update { it.copy(peerName = null) }
        updateHostNotification()
    }

    // ---------------- Thong bao ----------------
    private fun createChannels() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(NotificationChannel(CH_HOST, "Đang chia sẻ màn hình", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(CH_REQ, "Yêu cầu điều khiển", NotificationManager.IMPORTANCE_HIGH))
    }

    private fun pi(action: String, code: Int, sid: String? = null) = PendingIntent.getService(
        this, code, Intent(this, HostService::class.java).setAction(action).putExtra(EXTRA_SID, sid),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    private fun hostNotification(): Notification {
        val peer = peerName.takeIf { sid != null }
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CH_HOST)
            .setSmallIcon(android.R.drawable.ic_menu_share)
            .setContentTitle(if (peer != null) "Đang bị điều khiển bởi $peer"
                else if (Prefs.autoAccept(this)) "RemoteView – vào thẳng đang bật"
                else "RemoteView đang chờ kết nối")
            .setContentText("ID ${Prefs.formatId(hostId)} · Mật khẩu $password")
            .setOngoing(true)
            .setContentIntent(open)
            .apply {
                if (peer != null) addAction(0, "Ngắt kết nối", pi(ACTION_KICK, 10))
                addAction(0, "Tắt chia sẻ", pi(ACTION_STOP, 11))
            }
            .build()
    }

    private fun updateHostNotification() {
        if (capturer == null || stopped) return
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_HOST, hostNotification())
    }

    private fun showRequestNotification(r: PendingRequest) {
        val open = PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, CH_REQ)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle("\"${r.from}\" muốn điều khiển điện thoại này")
            .setContentText("Chỉ chấp nhận nếu bạn biết người này. Tự từ chối sau 30 giây.")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setAutoCancel(true)
            .setTimeoutAfter(30_000)
            .setContentIntent(open)
            .addAction(0, "Chấp nhận", pi(ACTION_ACCEPT, 20, r.sid))
            .addAction(0, "Từ chối", pi(ACTION_REJECT, 21, r.sid))
            .build()
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_REQ, n)
    }

    override fun onDestroy() {
        stopped = true
        main.removeCallbacksAndMessages(null)
        hangup()
        ws?.close(1000, null); ws = null
        try { capturer?.stopCapture() } catch (_: Exception) {}
        capturer?.dispose(); capturer = null
        track?.dispose(); track = null
        videoSource?.dispose(); videoSource = null
        textureHelper?.dispose(); textureHelper = null
        factory?.dispose(); factory = null
        egl?.release(); egl = null
        HostBus.setPending(null)
        HostBus.update { HostState() }
        super.onDestroy()
    }
}

/** SdpObserver mac dinh khong lam gi, de override phan can thiet. */
open class SimpleSdp : SdpObserver {
    override fun onCreateSuccess(desc: SessionDescription) {}
    override fun onSetSuccess() {}
    override fun onCreateFailure(error: String?) {}
    override fun onSetFailure(error: String?) {}
}
