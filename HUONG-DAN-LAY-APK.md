# Cách lấy APK và app Windows

Có hai cách. **Cách 1 dễ hơn** vì không cần cài công cụ lập trình nào — GitHub tự build giúp bạn.

---

## Cách 1 — Để GitHub tự build (khuyên dùng)

### Bước 1. Đưa dự án lên GitHub
1. Tạo tài khoản tại github.com (miễn phí).
2. Bấm **New repository**, đặt tên (vd `remoteview`), chọn **Private**, bấm **Create**.
3. Ở trang kho vừa tạo, bấm **uploading an existing file**, rồi kéo **toàn bộ** các thư mục đã giải nén (`server`, `windows-app`, `android-app`, `.github`, …) vào và bấm **Commit changes**.
   - Lưu ý: phải có cả thư mục `.github` thì GitHub mới tự build.

### Bước 2. Lấy file
1. Vào tab **Actions** của kho.
2. Có hai quy trình chạy: *Build APK Android* và *Build app Windows*. Đợi vài phút cho đến khi hiện dấu ✓ xanh.
3. Bấm vào lần chạy, kéo xuống mục **Artifacts**:
   - **RemoteView-apk** → file APK để cài lên Honor 200.
   - **RemoteView-windows** → file cài đặt `.exe` cho máy tính.
4. Tải về, giải nén (file artifact là file .zip).

> Nếu quy trình hiện dấu ✗ đỏ, bấm vào xem dòng báo lỗi màu đỏ và gửi lại cho mình để sửa.

### Bước 3. Đưa máy chủ lên mạng
Xem phần "Dùng khác mạng / 4G" trong `README.md`: deploy lên Render.com (miễn phí) để lấy địa chỉ `https://...onrender.com`.

### Bước 4. Cài và dùng
- **Honor 200**: chép file APK sang máy, mở ra để cài. Lần đầu Android hỏi "cài từ nguồn không rõ" → cho phép.
- **Windows**: chạy file `.exe`, bấm qua cảnh báo SmartScreen (*More info → Run anyway*) vì app chưa mua chứng chỉ ký.
- Mở app, dán địa chỉ máy chủ ở ô **Máy chủ** → Lưu. Xong.

---

## Cách 2 — Tự build trên máy của bạn

**APK (cần Android Studio):**
1. Cài Android Studio (developer.android.com/studio).
2. *Open* → chọn thư mục `android-app`. Đợi tải Gradle.
3. *Build → Build App Bundle(s) / APK(s) → Build APK(s)*.
4. File ở `android-app/app/build/outputs/apk/debug/app-debug.apk`.

**App Windows (cần Node.js):**
1. Cài Node.js (nodejs.org).
2. Mở PowerShell trong thư mục `windows-app`, gõ:
   ```
   npm install
   npm run dist
   ```
3. File cài đặt ở thư mục `windows-app/dist/`.

**Chạy thử nhanh trong cùng Wi-Fi (không cần Render):**
Chạy máy chủ ngay trên máy tính bằng `server/start-server.bat`, rồi dùng địa chỉ `http://<IP-máy-tính>:8080` trong app.
