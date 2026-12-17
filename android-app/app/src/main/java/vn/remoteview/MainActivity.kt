package vn.remoteview

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var txtOnline: TextView
    private lateinit var dotOnline: View
    private lateinit var btnShare: Button
    private lateinit var boxId: View
    private lateinit var txtId: TextView
    private lateinit var txtPw: TextView
    private lateinit var sessionBar: View
    private lateinit var txtSession: TextView
    private lateinit var swAuto: SwitchCompat
    private lateinit var edtServer: EditText
    private var requestDialog: AlertDialog? = null

    private val projectionLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode == RESULT_OK && r.data != null) {
            val i = Intent(this, HostService::class.java)
                .setAction(HostService.ACTION_START)
                .putExtra(HostService.EXTRA_DATA, r.data)
            ContextCompat.startForegroundService(this, i)
        } else {
            Toast.makeText(this, "Bạn chưa cho phép quay màn hình", Toast.LENGTH_SHORT).show()
        }
    }
    private val notifLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    private val stateListener: (HostState) -> Unit = { s -> render(s) }
    private val requestListener: (PendingRequest?) -> Unit = { r -> showRequest(r) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        txtOnline = findViewById(R.id.txtOnline)
        dotOnline = findViewById(R.id.dotOnline)
        btnShare = findViewById(R.id.btnShare)
        boxId = findViewById(R.id.boxId)
        txtId = findViewById(R.id.txtId)
        txtPw = findViewById(R.id.txtPw)
        sessionBar = findViewById(R.id.sessionBar)
        txtSession = findViewById(R.id.txtSession)
        swAuto = findViewById(R.id.swAuto)
        edtServer = findViewById(R.id.edtServer)

        edtServer.setText(Prefs.server(this))

        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)

        findViewById<View>(R.id.step1).setOnClickListener {
            AlertDialog.Builder(this)
                .setTitle("Bật quyền Trợ năng")
                .setMessage("Trên Honor 200: Cài đặt → Hỗ trợ → Trợ năng → Ứng dụng đã tải về → RemoteView → Bật.\n\nQuyền này cho phép người bạn đã cho kết nối chạm, vuốt và bấm Quay lại/Màn hình chính trên điện thoại.")
                .setPositiveButton("Mở Cài đặt") { _, _ -> startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
                .setNegativeButton("Để sau", null).show()
        }
        findViewById<View>(R.id.step2).setOnClickListener { openBatterySettings() }
        findViewById<View>(R.id.step3).setOnClickListener { toggleShare() }
        btnShare.setOnClickListener { toggleShare() }

        findViewById<ImageView>(R.id.copyId).setOnClickListener { copy("ID", txtId.text.toString()) }
        findViewById<ImageView>(R.id.copyPw).setOnClickListener { copy("Mật khẩu", txtPw.text.toString()) }
        findViewById<ImageView>(R.id.btnNewPw).setOnClickListener { HostService.send(this, HostService.ACTION_NEW_PASSWORD) }
        findViewById<Button>(R.id.btnKick).setOnClickListener { HostService.send(this, HostService.ACTION_KICK) }

        swAuto.setOnClickListener {
            val on = swAuto.isChecked
            if (on) confirmAutoAccept() else setAuto(false)
        }

        val edtId = findViewById<EditText>(R.id.edtPeerId)
        val edtPw = findViewById<EditText>(R.id.edtPeerPw)
        findViewById<Button>(R.id.btnConnect).setOnClickListener {
            val id = edtId.text.toString().filter { it.isDigit() }
            val pw = edtPw.text.toString().trim()
            if (id.length != 9 || pw.isEmpty()) {
                Toast.makeText(this, "Nhập ID 9 số và mật khẩu", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            saveServer()
            startActivity(Intent(this, ViewerActivity::class.java).putExtra("id", id).putExtra("pw", pw))
        }
    }

    override fun onResume() {
        super.onResume()
        renderSteps()
        HostBus.listen(stateListener)
        HostBus.listenRequests(requestListener)
    }

    override fun onPause() {
        HostBus.unlisten(stateListener)
        HostBus.unlistenRequests(requestListener)
        requestDialog?.dismiss(); requestDialog = null
        saveServer()
        super.onPause()
    }

    private fun saveServer() = Prefs.setServer(this, edtServer.text.toString())

    private fun toggleShare() {
        if (HostBus.state.running) { HostService.send(this, HostService.ACTION_STOP); return }
        saveServer()
        if (!ControlService.isEnabled)
            Toast.makeText(this, "Chưa bật Trợ năng: máy kia chỉ xem được", Toast.LENGTH_LONG).show()
        AlertDialog.Builder(this)
            .setMessage("Ở bước tiếp theo, hãy chọn \"Toàn bộ màn hình\" rồi bấm Bắt đầu.")
            .setPositiveButton("Tiếp tục") { _, _ ->
                val mpm = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                projectionLauncher.launch(mpm.createScreenCaptureIntent())
            }.show()
    }

    private fun confirmAutoAccept() {
        AlertDialog.Builder(this)
            .setTitle("Vào thẳng, không cần bấm")
            .setMessage("Bất kỳ ai nhập đúng ID và mật khẩu sẽ điều khiển được điện thoại này ngay, không cần bạn bấm Chấp nhận.\n\nChỉ bật nếu đây là máy của bạn, hoặc bạn đã chủ động đưa mật khẩu cho người bạn tin tưởng. Điện thoại vẫn hiện báo khi đang bị điều khiển.")
            .setPositiveButton("Bật") { _, _ -> setAuto(true) }
            .setNegativeButton("Hủy") { _, _ -> swAuto.isChecked = false }
            .setOnCancelListener { swAuto.isChecked = false }
            .show()
    }

    private fun setAuto(on: Boolean) {
        swAuto.isChecked = on
        HostService.send(this, HostService.ACTION_SET_AUTO, bool = on)
    }

    @SuppressLint("SetTextI18n")
    private fun copy(label: String, value: String) {
        val v = value.replace(" ", "")
        if (v.isEmpty() || v.contains("—")) return
        (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(label, v))
        Toast.makeText(this, "Đã sao chép $label", Toast.LENGTH_SHORT).show()
    }

    private fun renderSteps() {
        markStep(R.id.num1, R.id.step1title, "1", ControlService.isEnabled, "Trợ năng đã bật", "Bật quyền Trợ năng")
        markStep(R.id.num3, R.id.step3title, "3", HostBus.state.running, "Đang chia sẻ màn hình", "Bật chia sẻ màn hình")
        findViewById<ImageView>(R.id.chk1).alpha = if (ControlService.isEnabled) 0f else 1f
        findViewById<ImageView>(R.id.chk3).alpha = if (HostBus.state.running) 0f else 1f
    }

    @SuppressLint("SetTextI18n")
    private fun markStep(numId: Int, titleId: Int, label: String, done: Boolean, doneText: String, todoText: String) {
        val num = findViewById<TextView>(numId)
        val title = findViewById<TextView>(titleId)
        num.setBackgroundResource(if (done) R.drawable.bg_step_done else R.drawable.bg_step_todo)
        num.text = if (done) "✓" else label
        num.setTextColor(getColor(if (done) R.color.ok else R.color.text))
        title.text = if (done) doneText else todoText
    }

    @SuppressLint("SetTextI18n")
    private fun render(s: HostState) {
        btnShare.text = if (s.running) "Tắt chia sẻ màn hình" else "Bật chia sẻ màn hình"
        txtOnline.text = when {
            !s.running -> "Chưa bật"
            s.error != null -> "Lỗi"
            s.online -> "Sẵn sàng"
            else -> "Đang kết nối…"
        }
        dotOnline.backgroundTintList = android.content.res.ColorStateList.valueOf(
            getColor(when { !s.running -> R.color.muted; s.online -> R.color.ok; s.error != null -> R.color.danger; else -> R.color.warn })
        )
        boxId.visibility = if (s.running) View.VISIBLE else View.GONE
        txtId.text = Prefs.formatId(s.id)
        txtPw.text = s.password
        if (swAuto.isChecked != s.autoAccept) swAuto.isChecked = s.autoAccept
        val inSession = s.peerName != null
        sessionBar.visibility = if (inSession) View.VISIBLE else View.GONE
        txtSession.text = "Đang bị điều khiển bởi ${s.peerName}"
        renderSteps()
    }

    private fun showRequest(r: PendingRequest?) {
        requestDialog?.dismiss(); requestDialog = null
        if (r == null || Prefs.autoAccept(this)) return
        requestDialog = AlertDialog.Builder(this)
            .setTitle("Yêu cầu điều khiển")
            .setMessage("\"${r.from}\" (${r.ip}) muốn điều khiển điện thoại này.\n\nChỉ chấp nhận nếu bạn biết người này. Họ sẽ thấy mọi thứ trên màn hình.")
            .setCancelable(false)
            .setPositiveButton("Chấp nhận") { _, _ -> HostService.send(this, HostService.ACTION_ACCEPT, r.sid) }
            .setNegativeButton("Từ chối") { _, _ -> HostService.send(this, HostService.ACTION_REJECT, r.sid) }
            .show()
    }

    private fun openBatterySettings() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        AlertDialog.Builder(this)
            .setTitle("Giữ app chạy nền trên Honor")
            .setMessage(
                "1. Cài đặt → Pin → Khởi chạy ứng dụng → RemoteView → tắt \"Quản lý tự động\", bật cả 3 mục.\n" +
                "2. Cho phép bỏ qua tối ưu hóa pin (nút bên dưới)." +
                if (pm.isIgnoringBatteryOptimizations(packageName)) "\n\n✓ Đã bỏ qua tối ưu hóa pin." else ""
            )
            .setPositiveButton("Bỏ qua tối ưu pin") { _, _ ->
                try {
                    @Suppress("BatteryLife")
                    startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                } catch (_: Exception) {
                    startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                }
            }
            .setNegativeButton("Đóng", null).show()
    }
}
