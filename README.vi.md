<p align="center">
  <img src="https://cdn.gh555.com/u/01KK1SAAR5B53SJXGNVQWP5EB6/FPXKHX4NKOZJ6.gif" width="100%" alt="qd (qqqide)">
  © 2005 <a href="https://www.gh555.com">gh555.com</a> All Rights Reserved.
</p>

# qd (qqqide)

[English](README.md) ｜ [简体中文](README.zh-CN.md) ｜ [繁體中文](README.zh-TW.md) ｜ [日本語](README.ja.md) ｜ [한국어](README.ko.md) ｜ [Deutsch](README.de.md) ｜ [Français](README.fr.md) ｜ [Español](README.es.md) ｜ [Português](README.pt-BR.md) ｜ [Русский](README.ru.md) ｜ [العربية](README.ar.md) ｜ [हिन्दी](README.hi.md) ｜ **Tiếng Việt**

**Một công cụ vibe coding kỳ cựu.** [Trực tiếp](https://live.bilibili.com/23005203)

Một công cụ thay thế [ Codex (Workbuddy) **+** VS Code ] và những kịch bản tương tự. Chỉ một qd là đủ <sup><a href="#user-content-fn1">[1]</a></sup>.

**Tải xuống:** <https://www.gh555.com/dl/qqqide> ｜ **Trang web:** <https://www.gh555.com/qd>

> **Kho chứa này là gì.** Mã nguồn runtime phía máy khách của qqqide: lớp vỏ Electron, phần tải của IDE, mã nguồn trình chạy tiến trình Rust, bảng kê thành phần và các tập lệnh biên dịch — được công bố để có thể đọc và kiểm toán mã (xem `LICENSE`; mã nguồn mở để xem, không phải giấy phép nguồn mở).
>
> **Hoan nghênh đóng góp** — báo lỗi, bản sửa, tài liệu, kiểm thử, bản dịch. Hãy bắt đầu từ `CONTRIBUTING.md`; người bảo trì và phạm vi của họ được liệt kê trong `TEAM.md`.
>
> **Dự án anh em cho VS Code / Code-OSS / VSCodium** — dán mọi thứ và truyền thông đa phương tiện ngay trong họ VS Code, kèm thảo luận lộ trình — nằm tại **[gh555com/qqq](https://github.com/gh555com/qqq)**. Cùng một nền tảng ý tưởng, hai sản phẩm khác nhau: một tiện ích cho trình soạn thảo bạn đang dùng, và một IDE độc lập.

<h2 align="center">Năng lực cốt lõi</h2>

Hãy hình dung: hôm nay bạn dùng Doubao, mai dùng GPT, ngày kia dùng Qwen. Nếu bạn chỉ muốn tìm một hai từ khóa trong toàn bộ lịch sử của mình, bạn sẽ làm thế nào? Không thể — vì không có nguyên liệu. **qqqide làm được.**

[qqqide được thiết kế ngay từ đầu để giải quyết chính bài toán này.](https://www.gh555.com/gaea/d/qqqide#docs/context-ownership) Nó kết nối được với bất kỳ mô hình lớn nào, và cấu trúc định địa chỉ năm cấp **project → quest → floor → house → room** (đã nộp đơn xin bằng sáng chế; [bài báo](https://www.gh555.com/gaea/d/qqqide#docs/project--quest--floor--house--room)) lưu giữ toàn bộ lịch sử của bạn như nguyên liệu: từ lập luận của AI, cuộc trò chuyện giữa hai bên, đến từng lệnh mà AI đã thực thi. Bạn thậm chí có thể dùng một hai tham số lệnh để tìm lại nhiệm vụ đó giữa biển lịch sử.

**Thực sự là truy xuất toàn bộ lịch sử tối thượng.**

Bảng trò chuyện AI của qqqide có chiều rộng cố định, nhưng có thể mở rộng trong trình soạn thảo. Hãy quan sát kỹ từng phần của thiết kế và bạn sẽ thấy: trong qqqide, mọi thứ đều là truy xuất.

**Thực sự nhanh chóng tìm lại một nhiệm vụ!**

**“Lịch sử cộng tác với AI” chính là tài sản của thời đại này.**

<h2 align="center">Một IDE thực sự bảo vệ quyền riêng tư và an toàn của bạn</h2>

1. **Mã nguồn được công khai trong kho chứa này và có thể kiểm toán.**
2. **[Điều khoản quyền riêng tư](https://www.gh555.com/legal): chịu sự giám sát; nhãn 的梦 (Dream) là công ty chứ không phải cá nhân; theo thông lệ, 的梦 không lưu tin nhắn trò chuyện của bạn** <sup><a href="#user-content-fn2">[2]</a></sup>.
3. **Thân thiện hơn với doanh nghiệp Trung Quốc.** Người phụ trách 110 của qqqide là Xie Liaoran (谢了然), thuộc Đội An ninh mạng, Công an Quận Pidu (Thành Đô). Có bất kỳ vấn đề gì, hãy gọi 110 và đề nghị chuyển đến người phụ trách trực tiếp. [川公网安备51012402001556号](https://beian.mps.gov.cn/#/query/webSearch?code=51012402001556) <sup><a href="#user-content-fn3">[3]</a></sup>
4. **Hệ thống dsecret độc quyền của qqqide** thực sự bắt đầu suy nghĩ và bảo vệ an toàn riêng tư của người dùng: [Liên kết 1](server-app/goods/dsecret) · [Liên kết 2](https://www.gh555.com/gaea/d/qqqide#docs/secret-redaction)

<h2 align="center">Năng lực mô hình đỉnh cao thực sự</h2>

Kết hợp với các mô hình đỉnh cao, đa phương thức có sẵn, dùng được ngay, giải quyết hoàn hảo vấn đề mạng (vượt tường lửa) và tài khoản, kết nối toàn cầu — dù bạn ở đâu cũng tận hưởng năng lực mô hình đỉnh cao, nhất là cửa sổ ngữ cảnh. Một công cụ, và cả dự án siêu lớn cấp ngân hàng cũng phát triển nhẹ nhàng (dự án càng lớn, lợi thế của qd càng rõ).

Tất cả là vì hơn 20 bằng sáng chế của qd đều chỉ tập trung vào: 1. (không để lại dấu răng) chỉ tối đa hóa năng lực nguyên bản của mô hình. 2. Khiến bạn nhanh hơn. 3. Khiến mọi thứ rẻ hơn.

Nếu bạn nói ở bất cứ đâu, với bất kỳ ai: qd là công cụ vibe coding tuyệt nhất tôi từng dùng. Tôi sẽ không ngạc nhiên <sup><a href="#user-content-fn4">[4]</a></sup>.

<h2 align="center">Điểm nổi bật</h2>

- **Di động từ thiết kế — bản chính thức chỉ có bản di động.** Không chiếm chỗ trên ổ C: giải nén là cài, xóa là gỡ.

- **Siêu nhẹ.** Bạn có thể thấy ngay: 1/10 mức dùng bộ nhớ.

- **Đa nền tảng.** Độ phủ phiên bản: Windows 7 SP1 → 11, macOS (Intel và Apple Silicon), Linux x64.

- **Đa phương thức tích hợp.** Cửa sổ ngữ cảnh, suy luận và năng lực đa phương thức hàng đầu. Dùng ngay sau khi mở.

- **Dán mọi thứ, WYSIWYG.** Ảnh chụp màn hình, tệp hình ảnh / video / âm thanh, thư mục, trang HTML và đoạn clipboard được dán thẳng vào bất kỳ tài liệu nào — `.md`, `.txt`, phần mở rộng tùy chỉnh, thậm chí tệp không có phần mở rộng — và hiển thị ngay tại chỗ dưới dạng khung sống có thể xem trước, phát và xuất.

  Độc nhất vô nhị: một cách sắp xếp ý tưởng không nơi nào khác trên thế giới có.

- **Trình quản lý tệp Roam.** Điều hướng khắp toàn máy (không chỉ dự án hiện tại).

- **Khung nhìn AI độc đáo.** [Một cửa sổ có thể điều phối phát triển nhiều dự án (đặc biệt có lợi cho phát triển kết hợp front-end và back-end).](https://www.gh555.com/gaea/d/qqqide?lang=vi#docs/add-project)

- **Bất kỳ mô hình nào.** BYOK tùy chọn — kết nối mọi API Key tùy chỉnh + mô hình cục bộ.

- **Lõi timeline tự phát triển (đã nộp đơn patent) — rào cản cạnh tranh của chúng tôi.** [Bài 1](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff-ai-capability) · [Bài 2](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff)

- **Ba trong một.** Ba bảng điều khiển nguyên bản hợp nhất, dùng chung tác nhân AI và bộ nhớ, đa nhiệm song song thật sự, kèm giám sát và dẫn dắt tinh tế (trải nghiệm tốt hơn trên màn hình 4K).

- **Giá trị vượt trội.** Từ tài nguyên tiêu thụ, thời gian nhà phát triển tiêu thụ, tiền bạc tiêu thụ. Chúng tôi trao bạn thời gian miễn phí đủ dài — để bạn tự đánh giá và trả lời: [tôi có thể đi xa đến đâu?](https://www.gh555.com/qd)

<h2 align="center">So sánh</h2>

| Tiêu chí | Giải pháp chính thống | qd (qqqide) |
| --- | --- | --- |
| Xuất thân | Ký sinh vào plugin / fork VSCodium (không chạm được lõi) | Lõi tự phát triển, mọi chuẩn đều thiết kế từ 0 |
| Ngữ cảnh | Hộp đen, người dùng không có quyền quản trị | Minh bạch, có thể cùng tham gia quản trị |
| Tài sản lịch sử | Không có "nguyên liệu" | Tài sản cấp nguyên liệu ＋ tìm kiếm toàn cục ngoại tuyến, lấy lại ngay bất kỳ tác vụ nào đã qua |
| Đa nhiệm | Một hội thoại một dòng | Ba panel (ba trong một) hợp nhất nguyên bản · song song thật |
| Hình thức | Bám chặt vào vật chủ, ngày càng nặng | Ứng dụng độc lập · chiếm dụng ~1/10 tài nguyên · di động |
| Thuộc về | Dữ liệu đi theo tài khoản | Tài sản đi theo con người, dùng được ngoại tuyến |

<h2 align="center">Kiến trúc</h2>

qqqide là một hệ thống máy tính để bàn bốn lớp:

| Lớp | Thư mục | Vai trò |
| --- | --- | --- |
| Trình khởi chạy | *(phân phối riêng)* | Trình khởi chạy gốc siêu nhỏ: điều phối, tự cập nhật nguyên tử có xác minh |
| Lớp vỏ | `shell/` | Tiến trình chính Electron (TypeScript → esbuild): cửa sổ, cầu IPC, quản lý tiến trình và thành phần |
| Trình chạy | `ghrun/` | Trình chạy tiến trình Rust: mỗi lệnh một tiến trình, giới hạn tài nguyên cấp hạt nhân, giám sát treo |
| Phần tải | `server-app/` | Bản thân IDE: UI, trình soạn thảo, bảng AI, thành phần tích hợp (tải lại nóng được) |

Electron được cố định ở **22.3.27** có chủ đích — đó là dòng cuối cùng chạy được trên Windows 7 SP1. Những đánh đổi đi kèm và các phòng thủ bù trừ được ghi trong `SECURITY.md`.

<h2 align="center">Bố cục kho chứa</h2>

```
shell/            Mã nguồn tiến trình chính Electron (TypeScript)
server-app/       Phần tải IDE: core, bảng AI, trình soạn thảo, goods, locales (13 ngôn ngữ)
ghrun/            Mã nguồn trình chạy tiến trình Rust + giám sát
shell-build/      Tập lệnh build: đóng gói esbuild, máy chủ dev, đóng gói phát hành
engines/          Bảng kê thành phần + binary dựng sẵn (trình chạy tiến trình, ripgrep) + cầu Python
assets/           DLL runtime VC++ cục bộ của ứng dụng (tương thích Windows 7)
ci/               Kiểm tra tĩnh (node --check) và kiểm thử đơn vị (node:test)
docs/             Thuật ngữ, ghi chú công khai, papers/ (thiết kế & bài viết, bằng sáng chế, quyền tác giả phần mềm), guides/ (hướng dẫn sử dụng)
.github/          Quy trình CI
```

<h2 align="center">Biên dịch và kiểm thử</h2>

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

<h2 align="center">Những gì cố ý không có trong kho chứa này</h2>

Để giữ cây công khai dễ soát xét, những phần này nằm ngoài kho:

| Phần | Lý do |
| --- | --- |
| `launcher/` | Trình khởi chạy gốc được phân phối dưới dạng binary; mã nguồn được duy trì riêng |
| `op/`, `tools/`, `proxy/` | Đường ống dịch nội bộ, công cụ phát hành, trợ giúp mạng |
| `do/` | Tài liệu kỹ thuật nội bộ |
| Đầu ra build | `shell-out/`, gói thành phẩm và hiện vật phát hành không bao giờ được commit |

Vì vậy kho chứa này không phải công thức một lệnh để tái tạo sản phẩm phát hành — mà là phần lõi có thể đọc và kiểm toán: lớp vỏ + phần tải + trình chạy + tập lệnh build, với toàn bộ đường đi toàn vẹn của cập nhật đều hiển hiện.

<h2 align="center">Bảo mật và quyền riêng tư</h2>

- `SECURITY.md` — mô hình mối đe dọa, các phòng thủ đang có (cập nhật có chữ ký, cứng hóa điều hướng, ghi nguyên tử) và những đánh đổi đã biết (vì sao nới lỏng `webSecurity`/`sandbox` cho nội dung cục bộ; vì sao Electron 22).
- `PRIVACY.md` — các lớp trường đo từ xa chính xác (chỉ bộ đếm tổng hợp và thông tin môi trường; không bao giờ gồm nội dung tệp, prompt hay phím bấm), cùng tính chất hoàn toàn cục bộ của dữ liệu dự án và clipboard.
- `secret-guard` — trình quét cục bộ tùy chọn phát hiện các định dạng thông tin xác thực đã biết trước khi bị commit.

Rất hoan nghênh báo cáo bảo mật: xem `SECURITY.md` để biết kênh riêng tư.

<h2 align="center">Đóng góp</h2>

**Pull request từ bên ngoài luôn mở.** Báo lỗi, bản sửa, tài liệu, kiểm thử và đính chính bản dịch đều được hoan nghênh; PR nhắm vào `qq` được xem xét trong vòng 3 ngày làm việc. Bắt đầu từ `CONTRIBUTING.md`, và xem `TEAM.md` để biết ai bảo trì mảng nào.

Báo cáo bảo mật đi qua kênh riêng tư trong `SECURITY.md` — xin đừng mở issue công khai cho những vấn đề này.

Mới làm quen với thuật ngữ (`floor`, `house`, `goods`, `qgs`, …)? Xem `docs/GLOSSARY.md`. Bản đồ cấp mô-đun của phần tải và các điểm tích hợp toàn cục của nó nằm trong `docs/MODULE-MAP.md`.

<h2 align="center">Giấy phép</h2>

**Mã nguồn công khai và có thể kiểm toán — nhưng không phải giấy phép nguồn mở.** Bạn có thể xem và nhân bản mã cho việc học cá nhân, nghiên cứu và soát xét bảo mật / kiểm toán. Sử dụng thương mại, phân phối lại, fork/mirror, tác phẩm phái sinh và mô phỏng UI/trade dress của sản phẩm đều không được phép. Điều khoản đầy đủ: [`LICENSE`](LICENSE).

<h2 align="center">Liên hệ</h2>

- Trang chính thức: <https://www.gh555.com/qd> · Tải xuống: <https://www.gh555.com/dl/qqqide>
- Tiến độ phát triển từ 2026.05.16: <https://github.com/gh555com/qqq/discussions/7>
- Nhật ký thay đổi: <https://www.gh555.com/gaea/d/qqqide#changelog>
- Email: **info@gh555.com** (chung) · **29492511@qq.com** (bảo mật)

<p align="center">
Sichuan Dream Technology Co., Ltd. · Thành Đô, Trung Quốc
</p>

<sub id="fn1">[1] Ít là nhiều. Thứ chúng ta thực sự cần chỉ là một nền tảng sạch nhất, có thể phóng thích tốt nhất năng lực nguyên bản của mô hình. Có nền tảng đó, chúng ta làm được mọi việc. qqqide đã có sẵn trình soạn thảo, trình quản lý phiên bản đang chờ cấp bằng sáng chế cùng mọi phụ thuộc khác — dùng được ngay.</sub>

<sub id="fn2">[2] Để tiện đối chiếu sổ sách, máy chủ chỉ lưu phần đầu câu hỏi của người dùng. Mặt khác, nếu người dùng chủ động yêu cầu lưu — như các trường hợp 「Chia sẻ」 — máy chủ sẽ lưu theo chỉ dẫn của người dùng.</sub>

<sub id="fn3">[3] Về bản chất, qqqide có thể là IDE duy nhất bạn dùng được nằm dưới thẩm quyền của công an Trung Quốc.</sub>

<sub id="fn4">[4] Trừ khi bạn cố tình bỏ lỡ, bạn sẽ sớm tự làm điều đó với chính mình ngay tại nhà.</sub>

<sub>Từ khóa: AI IDE, IDE di động, dán WYSIWYG, dán hình ảnh, trình quản lý tệp, đa phương tiện, xem trước Markdown, xem trước phương tiện, dòng thời gian, diff, cập nhật mã hóa, Ed25519, trình soạn thảo, Windows 7, tìm kiếm toàn bộ lịch sử, định địa chỉ năm cấp, 粘贴图片, ファイルマネージャー, Bild einfügen, 이미지 붙여넣기, Вставить изображение, لصق الصورة, Pegar imagen, Coller une image, Colar imagem, छवि चिपकाएं</sub>
