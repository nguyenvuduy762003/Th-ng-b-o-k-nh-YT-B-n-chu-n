# YouTube Notifier Dashboard Chuẩn

Đây là bản chuẩn có dashboard giống web cũ:

- Màn hình đăng nhập Admin
- Sidebar trái: Quản lý kênh, Quản lý Groups, Bảng giá, Lịch sử gói, Hỗ trợ, Đăng xuất
- Quản lý kênh YouTube dạng bảng
- Quản lý Telegram Groups
- Bot gửi thông báo Telegram khi kênh YouTube có video mới
- Quên mật khẩu qua Gmail SMTP
- Không cần tài khoản/mật khẩu YouTube

## Chạy local

```bash
npm install
cp .env.example .env
npm start
```

Mở:

```text
http://localhost:3000
```

Tài khoản mặc định nếu chưa đổi env:

```text
admin
Admin@123456789
```

## Deploy Render

Nếu upload toàn bộ file trong thư mục này ra ngoài cùng GitHub repo:

```text
Root Directory: để trống
Build Command: npm install
Start Command: npm start
```

Nếu upload cả thư mục `youtube-notifier-dashboard-chuan` lên GitHub:

```text
Root Directory: youtube-notifier-dashboard-chuan
Build Command: npm install
Start Command: npm start
```

## Environment Variables cần thêm trên Render

```text
SESSION_SECRET=thongbaoyt_secret_987654321
DEFAULT_ADMIN_USERNAME=admin
DEFAULT_ADMIN_PASSWORD=Admin@123456789
DEFAULT_ADMIN_EMAIL=gmailcuaban@gmail.com
ALLOW_REGISTER=false
APP_BASE_URL=https://link-web-cua-ban.onrender.com
CHECK_INTERVAL_CRON=*/1 * * * *
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=gmailcuaban@gmail.com
SMTP_PASS=google_app_password
SMTP_FROM=YouTube Notify <gmailcuaban@gmail.com>
```

`SMTP_PASS` là Google App Password, không phải mật khẩu Gmail thường.

## Quy trình dùng web

1. Đăng nhập Admin
2. Vào Quản lý Groups
3. Tạo Group Telegram với Chat ID và Bot Token
4. Vào Quản lý kênh
5. Thêm link kênh YouTube
6. Bật kích hoạt
7. Bấm Vừa đăng video để kiểm tra thủ công

## Lưu ý

Bản này dùng file JSON trong thư mục data để lưu dữ liệu. Nếu dùng Render free, dữ liệu có thể mất khi redeploy/restart. Muốn dùng lâu dài nên nâng cấp database.
