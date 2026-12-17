# RemoteView – điều khiển từ xa kiểu UltraView

Điều khiển qua lại giữa **máy tính Windows** và **điện thoại Android** (đã tính cho Honor 200 / MagicOS), hoặc giữa **hai điện thoại Android**.

| Đi điều khiển ↓ / Bị điều khiển → | Windows | Android (Honor 200…) |
|---|---|---|
| Windows (app hoặc trình duyệt) | ✅ | ✅ |
| Android (app hoặc trình duyệt) | ✅ | ✅ |
| iPhone (Safari) | ✅ | ✅ |

> iPhone chỉ đi điều khiển được, **không** bị điều khiển được, vì Apple không cho phép.

## Cấu trúc

```
server/        Máy chủ kết nối (Node.js) + trang điều khiển dùng chung
windows-app/   App Windows (Electron): cho phép điều khiển máy này + điều khiển máy khác
android-app/   App Android (Kotlin): cho phép điều khiển điện thoại này + điều khiển máy khác
```

Cách hoạt động giống UltraView: mỗi máy có **ID 9 số + mật khẩu**. Người đi điều khiển nhập ID và mật khẩu, máy bị điều khiển phải bấm **Chấp nhận** thì phiên mới bắt đầu. Máy chủ chỉ giúp hai máy tìm thấy nhau. Hình ảnh và lệnh điều khiển đi **thẳng giữa hai máy** qua WebRTC và được mã hóa.

---

## Bước 1 – Chạy máy chủ

Cần **Node.js 18+** (tải tại nodejs.org).

```bash
cd server
npm install
npm start
```

Máy chủ chạy ở cổng `8080`. Nếu chạy máy chủ ngay trên máy tính Windows thì:

- Xem IP của máy bằng lệnh `ipconfig` (ví dụ `192.168.1.10`). Địa chỉ máy chủ khi đó là `http://192.168.1.10:8080`.
- Nếu Windows hỏi về tường lửa (Firewall), hãy bấm **Allow**.
- Thử mở `http://192.168.1.10:8080` bằng trình duyệt trên điện thoại. Thấy trang "RemoteView" là được.

### Dùng khác mạng / 4G (không cần chung Wi-Fi)

Chỉ cần hai máy có Internet. Làm hai việc sau, đều **miễn phí**:

**a) Đưa máy chủ lên Internet (Render.com, gói Free)**

1. Đẩy thư mục này lên một kho GitHub.
2. Vào render.com → *New → Blueprint* → chọn kho đó. File `render.yaml` đã cấu hình sẵn.
3. Sau khi deploy xong, bạn được một địa chỉ dạng `https://remoteview-xxxx.onrender.com`. Dùng địa chỉ này làm **Máy chủ** trong cả app Windows lẫn Android.

> Gói Free của Render "ngủ" sau 15 phút không dùng; lần kết nối đầu sau khi ngủ phải đợi ~1 phút cho máy chủ thức dậy. App tự gửi tín hiệu giữ kết nối trong lúc đang chạy nên không bị ngắt giữa chừng.

**b) Bật TURN để đi được qua 4G (Cloudflare, 1.000 GB/tháng miễn phí)**

Mạng 4G ở Việt Nam thường chặn kết nối trực tiếp giữa hai máy, nên cần một máy chủ chuyển tiếp (TURN). Cloudflare cho miễn phí:

1. Tạo tài khoản Cloudflare → vào **Realtime → TURN** → tạo một TURN key.
2. Trong phần cài đặt của dịch vụ trên Render, thêm 2 biến môi trường:
   - `CF_TURN_KEY_ID` = Turn Token ID
   - `CF_TURN_API_TOKEN` = API Token
3. Lưu lại. Máy chủ sẽ tự cấp thông tin TURN cho hai máy mỗi khi kết nối.

Nếu bạn thích tự dựng TURN riêng (coturn) thay cho Cloudflare, dùng biến `TURN_URL`, `TURN_USER`, `TURN_PASS`.

Khi chưa cấu hình TURN, hai máy khác mạng có thể báo *"Không kết nối trực tiếp được"*.

---

## Bước 2 – App Windows

```bash
cd windows-app
npm install
npm start            # chạy thử
npm run dist         # tạo file cài đặt .exe trong thư mục dist/
```

- Ở ô **Máy chủ** phía dưới, nhập địa chỉ máy chủ rồi bấm **Lưu**.
- Bên trái app hiện **ID và mật khẩu** của máy này. Gửi hai thông tin này cho người cần điều khiển máy bạn.
- Bên phải app là phần **điều khiển máy khác**: nhập ID và mật khẩu của máy kia rồi bấm Kết nối.
- Tích **Chạy khi mở máy** nếu muốn app luôn sẵn sàng như UltraView.

Lưu ý: nếu muốn điều khiển cả những cửa sổ chạy bằng quyền Administrator (cửa sổ UAC, Task Manager…), hãy chạy RemoteView bằng *Run as administrator*.

---

## Bước 3 – App Android (Honor 200)

1. Cài **Android Studio**, chọn *Open* và mở thư mục `android-app`. Đợi Android Studio tải Gradle và các thư viện.
2. Bật **Tùy chọn nhà phát triển** và **Gỡ lỗi USB** trên điện thoại (Cài đặt → Giới thiệu về điện thoại → bấm 7 lần vào *Số bản dựng*). Cắm cáp vào máy tính rồi bấm ▶ Run.
   Một cách khác: vào *Build → Build APK(s)*, sau đó chép file `app/build/outputs/apk/debug/app-debug.apk` sang điện thoại để cài.
3. Mở app trên điện thoại, nhập **Địa chỉ máy chủ**, rồi làm lần lượt 3 nút:
   1. **Bật quyền Trợ năng**: Cài đặt → Hỗ trợ → Trợ năng → RemoteView → Bật. Có quyền này thì máy kia mới chạm, vuốt được. Không có thì máy kia chỉ xem được.
   2. **Tắt tối ưu pin**: Cài đặt → Pin → Khởi chạy ứng dụng → RemoteView → tắt *Quản lý tự động*, bật cả 3 mục. MagicOS hay tự tắt app chạy nền, nên bước này rất quan trọng.
   3. **Bật chia sẻ màn hình**: khi Android hỏi, chọn **Toàn bộ màn hình** (không chọn *Một ứng dụng*).
4. App sẽ hiện ID và mật khẩu. Khi có người xin kết nối, app hiện hộp thoại hoặc thông báo kèm nút **Chấp nhận / Từ chối**. Không bấm gì thì yêu cầu tự bị từ chối sau 30 giây.

Muốn **điện thoại điều khiển máy khác**, nhập ID và mật khẩu ở mục *Điều khiển máy khác*. Cách này dùng được cho cả máy tính Windows lẫn điện thoại Android khác.

### Vào thẳng, không cần bấm Chấp nhận

Trong lúc đang chia sẻ, có công tắc **"Vào thẳng, không cần bấm"**. Bật lên thì ai nhập đúng ID và mật khẩu sẽ vào ngay, không cần người ở máy bấm Chấp nhận — tiện cho máy của chính bạn, hoặc khi bạn đã chủ động đưa mật khẩu cho người mình tin tưởng.

Lưu ý: điện thoại/máy tính **vẫn luôn hiện dấu hiệu đang bị điều khiển** (dải đỏ trong app, thông báo thường trực, và biểu tượng quay màn hình của Android). Đây là chủ ý: một thiết bị bị xem và điều khiển thì người dùng nó cần được biết. App không có và sẽ không có chế độ ẩn hoàn toàn việc này.

---

## Thao tác khi điều khiển

**Điều khiển máy Windows**
- Bằng chuột: dùng như bình thường (click, kéo thả, chuột phải, cuộn).
- Bằng điện thoại: chạm = click, chạm rồi kéo = kéo thả, giữ lâu = chuột phải, vuốt 2 ngón = cuộn.
- Thanh công cụ có nút ⊞ (phím Windows), ⇆ (Alt+Tab), Esc, **R** (lần chạm tiếp theo là chuột phải) và ⌨ (mở bàn phím ảo).
- Gõ tiếng Việt: gõ bằng bộ gõ trên máy của bạn (Unikey, Telex trên điện thoại…), chữ có dấu sẽ hiện đúng trên máy kia.

**Điều khiển điện thoại Android**
- Chạm, vuốt, giữ lâu hoạt động như trên điện thoại thật. Thao tác được thực hiện sau khi bạn nhấc ngón tay hoặc nhả chuột.
- Chuột phải hoặc phím Esc = Quay lại. Cuộn chuột hoặc vuốt 2 ngón = cuộn.
- Thanh công cụ có các nút ◁ Quay lại, ○ Màn hình chính, ▢ Ứng dụng gần đây, ⇩ Kéo thanh thông báo.
- Gõ chữ: bấm vào ô nhập trên điện thoại bị điều khiển, rồi gõ trên bàn phím của bạn.

---

## Giới hạn hiện tại

- **Chạm trên Android có độ trễ nhỏ**: cử chỉ được gửi đi sau khi nhấc ngón tay, nên kéo thả không mượt bằng UltraView. Có thể cải tiến bằng cách dùng `continueStroke` (Android 8+).
- **Không truyền âm thanh và file.** Có thể bổ sung sau qua DataChannel.
- **Một số màn hình Android bị đen**: app ngân hàng và màn hình nhập mật khẩu chặn quay màn hình. Đây là cơ chế bảo vệ của Android.
- **Windows chỉ chia sẻ màn hình chính** nếu máy có nhiều màn hình.
- **Ctrl+Alt+Del và màn hình khóa Windows** không điều khiển được, vì cần dịch vụ hệ thống riêng.
- **Mật khẩu đổi mỗi lần mở app** (trừ khi bạn tự đặt). ID được giữ cố định cho từng máy.
- **Gói Render Free ngủ sau 15 phút** không dùng; lần đầu kết nối lại hơi chậm. Trả phí ($7/tháng) thì hết ngủ.

## An toàn

- Chỉ bấm Chấp nhận khi biết rõ người đang xin kết nối. Người điều khiển thấy toàn bộ màn hình, kể cả tin nhắn và thông báo.
- Máy chủ khóa địa chỉ IP 1 phút nếu nhập sai mật khẩu 5 lần liên tiếp.
- Khi dùng qua Internet, hãy đặt máy chủ sau HTTPS (ví dụ dùng Caddy hoặc Nginx) để kết nối được mã hóa.
