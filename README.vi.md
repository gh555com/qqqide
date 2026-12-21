<p align="center">
  <img src="https://cdn.gh555.com/u/01KK1SAAR5B53SJXGNVQWP5EB6/FPXKHX4NKOZJ6.gif" width="100%" alt="qd (qqqide)">
  © 2005 <a href="https://www.gh555.com">gh555.com</a> All Rights Reserved.
</p>

# qd (qqqide)

[English](README.md) ｜ [简体中文](README.zh-CN.md) ｜ [繁體中文](README.zh-TW.md) ｜ [日本語](README.ja.md) ｜ [한국어](README.ko.md) ｜ [Deutsch](README.de.md) ｜ [Français](README.fr.md) ｜ [Español](README.es.md) ｜ [Português](README.pt-BR.md) ｜ [Русский](README.ru.md) ｜ [العربية](README.ar.md) ｜ [हिन्दी](README.hi.md) ｜ **Tiếng Việt**

**Một công cụ vibe coding kỳ cựu.**

**Một IDE di động có AI cho Windows 7–11 (x64) và macOS.** Dán mọi thứ với xem trước WYSIWYG, duyệt bất kỳ thư mục nào, lưu mọi phiên bản tệp trong dòng thời gian, và lập kế hoạch / xây dựng / đánh giá bằng bảng AI tích hợp — chỉ từ một thư mục, không cần trình cài đặt.

**Tải xuống:** <https://www.gh555.com/dl/qqqide> ｜ **Trang web:** <https://www.gh555.com/qd>

## Vì sao là qqqide

> Hãy hình dung: hôm nay bạn dùng Doubao, mai dùng GPT, ngày kia dùng Qwen. Nếu bạn chỉ muốn tìm một hai từ khóa trong toàn bộ lịch sử của mình, bạn sẽ làm thế nào? Không thể — vì không có nguyên liệu. **qqqide làm được.**
>
> qqqide được thiết kế ngay từ đầu để giải quyết chính bài toán này. Nó kết nối được với bất kỳ mô hình lớn nào, và cấu trúc định địa chỉ năm cấp **project → quest → floor → house → room** (đã nộp đơn xin bằng sáng chế) lưu giữ toàn bộ lịch sử của bạn như nguyên liệu: từ lập luận của AI, cuộc trò chuyện giữa hai bên, đến từng lệnh mà AI đã thực thi. Bạn thậm chí có thể dùng một hai tham số lệnh để tìm lại nhiệm vụ đó giữa biển lịch sử.
>
> **Thực sự là tìm kiếm toàn văn tối thượng.**
>
> Bảng trò chuyện AI của qqqide có chiều rộng cố định, nhưng có thể mở rộng trong trình soạn thảo. Hãy quan sát kỹ từng phần của thiết kế và bạn sẽ thấy: trong qqqide, mọi thứ đều là truy xuất.
>
> **Thực sự là truy xuất toàn bộ lịch sử tối thượng.**
>
> **“Lịch sử cộng tác với AI” chính là tài sản của thời đại này.**

> **Kho chứa này là gì.** Mã nguồn runtime phía máy khách của qqqide: lớp vỏ Electron, phần tải của IDE, mã nguồn trình chạy tiến trình Rust, bảng kê thành phần và các tập lệnh biên dịch — được công bố để có thể đọc và kiểm toán mã (xem `LICENSE`; mã nguồn mở để xem, không phải giấy phép nguồn mở).
>
> **Hoan nghênh đóng góp** — báo lỗi, bản sửa, tài liệu, kiểm thử, bản dịch. Hãy bắt đầu từ `CONTRIBUTING.md`; người bảo trì và phạm vi của họ được liệt kê trong `TEAM.md`.
>
> **Dự án anh em cho VS Code / Code-OSS / VSCodium** — dán mọi thứ và truyền thông đa phương tiện ngay trong họ VS Code, kèm thảo luận lộ trình — nằm tại **[gh555com/qqq](https://github.com/gh555com/qqq)**. Cùng một nền tảng ý tưởng, hai sản phẩm khác nhau: một tiện ích cho trình soạn thảo bạn đang dùng, và một IDE độc lập.

## Điểm nổi bật

- **Dán mọi thứ, WYSIWYG.** Ảnh chụp màn hình, tệp hình ảnh / video / âm thanh, thư mục, trang HTML và đoạn clipboard được dán thẳng vào bất kỳ tài liệu nào — `.md`, `.txt`, phần mở rộng tùy chỉnh, thậm chí tệp không có phần mở rộng — và hiển thị ngay tại chỗ dưới dạng khung sống có thể xem trước, phát và xuất.
- **Trình duyệt tệp Roam.** Điều hướng ưu tiên bàn phím trên toàn bộ máy (không chỉ dự án hiện tại), vị trí gần đây, sao chép / di chuyển / xóa theo giao dịch có thể tiếp tục, và tích hợp clipboard với trình quản lý tệp của hệ điều hành.
- **Bảng AI.** Trò chuyện đa nhiệm với các tầng được lưu bền, nén ngữ cảnh, cấp độ AI theo từng nhiệm vụ, gọi công cụ (tệp, tìm kiếm, terminal, web) và **BYOK** — mang khóa API của riêng bạn, kết nối trực tiếp tới điểm cuối bạn cấu hình.
- **Trình soạn thảo và dòng thời gian.** Trình soạn thảo dựa trên Monaco với dòng thời gian phiên bản tệp cục bộ (chụp nhanh khi chỉnh sửa và khi AI / công cụ ghi xuống), so sánh cạnh nhau và khôi phục.
- **goods — thành phần tích hợp sẵn.** Một máy chủ thành phần điều khiển các công cụ của chính sản phẩm (terminal, hộp thư đến, tìm kiếm, git, dán ảnh, trình duyệt tệp, …) bằng một giao thức đăng ký duy nhất.
- **Tự cập nhật có chữ ký và nguyên tử.** Bản cập nhật toàn gói được xác minh bằng chữ ký Ed25519 (khóa công khai nhúng trong trình khởi chạy), được chuẩn bị ở nền và hoán đổi nguyên tử khi khởi động. Chi tiết trong `SECURITY.md`.
- **Di động từ thiết kế — phiên bản duy nhất.** Không cần trình cài đặt và không chiếm chỗ trên ổ C: giải nén là cài, xóa là gỡ — ứng dụng chạy từ một thư mục, dữ liệu dự án và ứng dụng đi theo. Một thư mục trạng thái cấp hệ điều hành nhỏ (`%LOCALAPPDATA%\qqqide` trên Windows) lưu trạng thái giữa các cửa sổ; danh sách chính xác trong `PRIVACY.md`.
- **1/10 bộ nhớ.** Khoảng một phần mười bộ nhớ so với các IDE máy tính phổ thông — trình khởi chạy mỏng, lớp vỏ gọn và trình chạy tiến trình gốc.
- **Mọi nền tảng, mọi chip.** Windows 7 SP1 → 11, macOS (Intel và Apple Silicon), Linux — trên cả x64 lẫn arm64, cùng một mã nguồn.

## Kiến trúc

qqqide là một hệ thống máy tính để bàn bốn lớp:

| Lớp | Thư mục | Vai trò |
| --- | --- | --- |
| Trình khởi chạy | *(phân phối riêng)* | Trình khởi chạy gốc siêu nhỏ: điều phối, tự cập nhật nguyên tử có xác minh |
| Lớp vỏ | `shell/` | Tiến trình chính Electron (TypeScript → esbuild): cửa sổ, cầu IPC, quản lý tiến trình và thành phần |
| Trình chạy | `ghrun/` | Trình chạy tiến trình Rust: mỗi lệnh một tiến trình, giới hạn tài nguyên cấp hạt nhân, giám sát treo |
| Phần tải | `server-app/` | Bản thân IDE: UI, trình soạn thảo, bảng AI, thành phần tích hợp (tải lại nóng được) |

Electron được cố định ở **22.3.27** có chủ đích — đó là dòng cuối cùng chạy được trên Windows 7 SP1. Những đánh đổi đi kèm và các phòng thủ bù trừ được ghi trong `SECURITY.md`.

## Bố cục kho chứa

```
shell/            Mã nguồn tiến trình chính Electron (TypeScript)
server-app/       Phần tải IDE: core, bảng AI, trình soạn thảo, goods, locales (13 ngôn ngữ)
ghrun/            Mã nguồn trình chạy tiến trình Rust + giám sát
shell-build/      Tập lệnh build: đóng gói esbuild, máy chủ dev, đóng gói phát hành
engines/          Bảng kê thành phần + binary dựng sẵn (trình chạy tiến trình, ripgrep) + cầu Python
assets/           DLL runtime VC++ cục bộ của ứng dụng (tương thích Windows 7)
ci/               Kiểm tra tĩnh (node --check) và kiểm thử đơn vị (node:test)
docs/             Thuật ngữ và ghi chú công khai
.github/          Quy trình CI
```

## Biên dịch và kiểm thử

Yêu cầu: **Node.js ≥ 16** (CI chạy Node 20), npm. Sản phẩm nhắm tới Windows; các tập lệnh build chạy trên Windows, Linux và macOS.

```bash
npm ci              # cài chuỗi công cụ phát triển (esbuild, TypeScript, …)
npm run build       # đóng gói shell/*.ts → shell-out/ (esbuild)
npm test            # kiểm thử đơn vị (node:test) — cỗ máy mã hóa, so sánh phiên bản, bộ tách lệnh cmd, …
npm run check       # cổng cục bộ đầy đủ: cú pháp + kiểu + kiểm thử
npm run lint        # ESLint (ba quy tắc, chỉ cảnh báo) trên phần tải
npm run smoke       # smoke đầu cuối: khởi động → dò → thoát (thư mục dữ liệu tạm cách ly, mã thoát khác 0 khi lỗi)
npm run dev         # vòng lặp phát triển: esbuild watch + máy chủ dev + Electron
```

`npm test` bao phủ những phần mà khi lỗi sẽ làm hỏng dữ liệu chứ không chỉ chạy sai: cỗ máy mã hóa văn bản (BOM / UTF-8 nghiêm ngặt / GBK), bộ tách lệnh Windows (tách dấu ngoặc kép / định tuyến spawn dạng mảng), so sánh phiên bản theo ngữ nghĩa, bộ phân tích dò `.gitignore`, và quy tắc gộp nhiều phiên bản của đội cửa sổ. CI (`.github/workflows/static-checks.yml`) chạy cổng cú pháp, `tsc --noEmit`, bộ kiểm thử và lint chỉ cảnh báo ở mỗi lần đẩy. `npm run smoke` khởi động lớp vỏ thật với webapp đi kèm trong thư mục dữ liệu tạm cách ly, chờ tín hiệu sẵn sàng của renderer, dò cầu preload qua IPC rồi thoát với mã trạng thái — CI (`.github/workflows/smoke.yml`) cũng chạy nó ở mỗi lần đẩy.

## Những gì cố ý không có trong kho chứa này

Để giữ cây công khai dễ soát xét, những phần này nằm ngoài kho:

| Phần | Lý do |
| --- | --- |
| `launcher/` | Trình khởi chạy gốc được phân phối dưới dạng binary; mã nguồn được duy trì riêng |
| `op/`, `tools/`, `proxy/` | Đường ống dịch nội bộ, công cụ phát hành, trợ giúp mạng |
| `do/` | Tài liệu kỹ thuật nội bộ |
| Đầu ra build | `shell-out/`, gói thành phẩm và hiện vật phát hành không bao giờ được commit |

Vì vậy kho chứa này không phải công thức một lệnh để tái tạo sản phẩm phát hành — mà là phần lõi có thể đọc và kiểm toán: lớp vỏ + phần tải + trình chạy + tập lệnh build, với toàn bộ đường đi toàn vẹn của cập nhật đều hiển hiện.

## Bảo mật và quyền riêng tư

- `SECURITY.md` — mô hình mối đe dọa, các phòng thủ đang có (cập nhật có chữ ký, cứng hóa điều hướng, ghi nguyên tử) và những đánh đổi đã biết (vì sao nới lỏng `webSecurity`/`sandbox` cho nội dung cục bộ; vì sao Electron 22).
- `PRIVACY.md` — các lớp trường đo từ xa chính xác (chỉ bộ đếm tổng hợp và thông tin môi trường; không bao giờ gồm nội dung tệp, prompt hay phím bấm), cùng tính chất hoàn toàn cục bộ của dữ liệu dự án và clipboard.
- `secret-guard` — trình quét cục bộ tùy chọn phát hiện các định dạng thông tin xác thực đã biết trước khi bị commit.

Rất hoan nghênh báo cáo bảo mật: xem `SECURITY.md` để biết kênh riêng tư.

## Đóng góp

**Pull request từ bên ngoài luôn mở.** Báo lỗi, bản sửa, tài liệu, kiểm thử và đính chính bản dịch đều được hoan nghênh; PR nhắm vào `qq` được xem xét trong vòng 3 ngày làm việc. Bắt đầu từ `CONTRIBUTING.md`, và xem `TEAM.md` để biết ai bảo trì mảng nào.

Báo cáo bảo mật đi qua kênh riêng tư trong `SECURITY.md` — xin đừng mở issue công khai cho những vấn đề này.

Mới làm quen với thuật ngữ (`floor`, `house`, `goods`, `qgs`, …)? Xem `docs/GLOSSARY.md`. Bản đồ cấp mô-đun của phần tải và các điểm tích hợp toàn cục của nó nằm trong `docs/MODULE-MAP.md`.

## Giấy phép

**Mã nguồn công khai và có thể kiểm toán — nhưng không phải giấy phép nguồn mở.** Bạn có thể xem và nhân bản mã cho việc học cá nhân, nghiên cứu và soát xét bảo mật / kiểm toán. Sử dụng thương mại, phân phối lại, fork/mirror, tác phẩm phái sinh và mô phỏng UI/trade dress của sản phẩm đều không được phép. Điều khoản đầy đủ: [`LICENSE`](LICENSE).

## Liên hệ

- Trang chính thức: <https://www.gh555.com/qd> · Tải xuống: <https://www.gh555.com/dl/qqqide>
- Tiến độ phát triển từ 2026.05.16: <https://github.com/gh555com/qqq/discussions/7>
- Nhật ký thay đổi: <https://www.gh555.com/gaea/d/qqqide#changelog>
- Email: **ky@gh555.com** (chung) · **29492511@qq.com** (bảo mật)

<p align="center">
Sichuan Dream Technology Co., Ltd. · Thành Đô, Trung Quốc
</p>

<sub>Từ khóa: AI IDE, IDE di động, dán WYSIWYG, dán hình ảnh, trình quản lý tệp, đa phương tiện, xem trước Markdown, xem trước phương tiện, dòng thời gian, diff, cập nhật mã hóa, Ed25519, trình soạn thảo, Windows 7, tìm kiếm toàn bộ lịch sử, định địa chỉ năm cấp, 粘贴图片, ファイルマネージャー, Bild einfügen, 이미지 붙여넣기, Вставить изображение, لصق الصورة, Pegar imagen, Coller une image, Colar imagem, छवि चिपकाएं</sub>
