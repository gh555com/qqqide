<p align="center">
  <img src="https://cdn.gh555.com/u/01KK1SAAR5B53SJXGNVQWP5EB6/FPXKHX4NKOZJ6.gif" width="100%" alt="qd (qqqide)">
  © 2005 <a href="https://www.gh555.com">gh555.com</a> All Rights Reserved.
</p>

# qd (qqqide)

[English](README.md) ｜ [简体中文](README.zh-CN.md) ｜ [繁體中文](README.zh-TW.md) ｜ [日本語](README.ja.md) ｜ **한국어** ｜ [Deutsch](README.de.md) ｜ [Français](README.fr.md) ｜ [Español](README.es.md) ｜ [Português](README.pt-BR.md) ｜ [Русский](README.ru.md) ｜ [العربية](README.ar.md) ｜ [हिन्दी](README.hi.md) ｜ [Tiếng Việt](README.vi.md)

**오래된 vibe coding 도구.** [라이브](https://live.bilibili.com/23005203)

[ Codex(Workbuddy) **+** VS Code ] 같은 시나리오를 도구 하나로 대체합니다. qd 하나면 충분합니다 <sup><a href="#user-content-fn1">[1]</a></sup>.

**다운로드:** <https://www.gh555.com/dl/qqqide> ｜ **웹사이트:** <https://www.gh555.com/qd>

> **이 저장소는 무엇인가.** qqqide의 클라이언트 런타임 소스 — Electron 셸, IDE 페이로드, Rust 프로세스 러너 소스, 컴포넌트 매니페스트, 빌드 스크립트 — 를 읽고 감사할 수 있도록 공개한 것입니다(`LICENSE` 참조; 소스 공개이며 오픈 소스 라이선스는 아닙니다).
>
> **기여를 환영합니다** — 버그 신고, 수정, 문서, 테스트, 번역. `CONTRIBUTING.md`에서 시작하세요. 유지보수자와 담당 영역은 `TEAM.md`에 있습니다.
>
> **VS Code / Code-OSS / VSCodium 자매 프로젝트** — VS Code 제품군 안에서 모든 것을 붙여넣기와 리치 미디어를 구현하고 로드맵 논의도 진행 중 — 는 **[gh555com/qqq](https://github.com/gh555com/qqq)**에 있습니다. 같은 아이디어 기반의 서로 다른 두 제품: 이미 쓰고 있는 편집기를 위한 확장 기능, 그리고 독립형 IDE.

<h2 align="center">핵심 역량</h2>

상상해 보세요: 오늘은 Doubao, 내일은 GPT, 모레는 Qwen을 씁니다. 그 모든 기록에서 키워드 한두 개만 찾고 싶다면 어떻게 하시겠습니까? 할 수 없습니다 — 원료가 없기 때문입니다. **qqqide는 할 수 있습니다.**

[qqqide는 바로 이 문제를 해결하기 위해 처음부터 설계되었습니다.](https://www.gh555.com/gaea/d/qqqide#docs/context-ownership) 어떤 대형 모델에도 연결할 수 있고, 특허 출원된 **project → quest → floor → house → room** 5단계 주소 지정 구조[(논문)](https://www.gh555.com/gaea/d/qqqide#docs/project--quest--floor--house--room)로 모든 기록을 원료로 보존합니다. AI의 추론, 여러분과의 대화, AI가 실행한 모든 명령까지. 명령 인자 한두 개만으로도 방대한 기록 속에서 그 작업을 되찾아낼 수 있습니다.

**진정한 궁극의 전체 기록 검색.**

qqqide의 AI 채팅 패널은 폭이 고정되어 있지만 편집기에서 확장할 수 있습니다. 설계 곳곳을 자세히 살펴보면 알게 됩니다: qqqide에서는 모든 것이 검색입니다.

**정말 빠른 작업 되찾기!**

**"AI와 협업해 온 역사"가 바로 이 시대의 자산입니다.**

<h2 align="center">당신의 개인정보와 보안을 진정으로 지키는 IDE</h2>

1. **소스 코드는 이 저장소에 공개되어 감사할 수 있습니다.**
2. **[개인정보 약관](https://www.gh555.com/legal): 감독을 받으며, 레이블 「的梦」(드림)은 개인이 아닌 회사이며, 원칙적으로 的梦은 사용자의 채팅 내용을 저장하지 않습니다** <sup><a href="#user-content-fn2">[2]</a></sup>.
3. **중국 기업에 더 친화적입니다.** qqqide의 110 담당 책임자는 청두 피두구 공안국 사이버보안 대대의 「 셰랴오란(謝了然) 」입니다. 문제가 생기면 110으로 전화해 직접 담당 책임자로 연결해 달라고 요청하세요. [川公网安备51012402001556号](https://beian.mps.gov.cn/#/query/webSearch?code=51012402001556) <sup><a href="#user-content-fn3">[3]</a></sup>
4. **qqqide만의 dsecret 체계**는 사용자의 개인정보 보안을 진지하게 고민하고 지켜 나가는 시스템입니다: [링크 1](server-app/goods/dsecret) · [링크 2](https://www.gh555.com/gaea/d/qqqide#docs/secret-redaction)

<h2 align="center">진짜 최상위 모델 역량</h2>

최상위 모델과 조합되고 멀티모달을 기본 탑재, 바로 사용할 수 있습니다. 네트워크(방화벽 우회)와 계정 문제를 완벽하게 해결하고 전 세계와 연결되어, 어디에 있든 최상위 모델 역량, 특히 컨텍스트 윈도우를 누릴 수 있습니다. 도구 하나로 은행급 초대형 프로젝트도 여유롭게 개발합니다(프로젝트가 클수록 qd의 우위는 더 커집니다).

모든 것은 qd의 20여 건 특허가 다음에만 집중하기 때문입니다: 1. (무치감) 모델 본연의 능력을 최대한으로 끌어내는 것. 2. 당신을 더 빠르게 만드는 것. 3. 모든 것을 더 저렴하게 만드는 것.

어디서 누구에게 "qd는 내가 써 본 가장 훌륭한 vibe coding 도구다"라고 말해도, 나는 놀라지 않을 것입니다 <sup><a href="#user-content-fn4">[4]</a></sup>.

<h2 align="center">하이라이트</h2>

- **태생이 포터블, 공식 배포는 포터블판뿐.** C 드라이브를 차지하지 않습니다: 압축을 풀면 설치, 삭제하면 제거.

- **극한의 경량.** 바로 확인하세요: 1/10 메모리 사용량.

- **크로스 플랫폼.** 버전 범위: Windows 7 SP1 → 11, macOS(Intel 및 Apple Silicon), Linux x64.

- **멀티모달 내장.** 최상급 컨텍스트 창, 추론 능력, 멀티모달 능력. 바로 사용 가능.

- **무엇이든 붙여넣기, WYSIWYG.** 스크린샷, 이미지 / 동영상 / 오디오 파일, 폴더, HTML 페이지, 클립보드 조각을 어떤 문서에든 그대로 붙여넣을 수 있습니다 — `.md`, `.txt`, 사용자 정의 확장자, 확장자 없는 파일까지 — 그리고 그 자리에서 미리보기·재생·내보내기가 가능한 살아 있는 프레임으로 렌더링됩니다.

  독보적: 세계 어디에도 없는 아이디어 편성 방식입니다.

- **Roam 파일 관리자.** 머신 전체를 넘나드는 탐색(현재 프로젝트만이 아니라).

- **독자적인 AI 뷰포트.** [하나의 창에서 여러 프로젝트를 총괄해 개발할 수 있습니다(프런트엔드·백엔드 통합 개발에 특히 유리).](https://www.gh555.com/gaea/d/qqqide?lang=ko#docs/add-project)

- **어떤 모델이든.** 선택 가능한 BYOK — 사용자 지정 API Key + 로컬 모델.

- **자체 특허 timeline 코어 — 진입 장벽.** [논문 1](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff-ai-capability) · [논문 2](https://www.gh555.com/gaea/d/qqqide#docs/timeline-diff)

- **삼통(三通) — 세 패널 일체.** 세 패널이 네이티브로 하나가 되어 AI 에이전트와 기억을 공유하고, 멀티태스크는 진짜 병렬로, 우아한 모니터링과 안내까지 (4K 디스플레이에서 더 좋은 경험).

- **극강의 가성비.** 자원 소모, 개발자 시간 소모, 비용 소모. 충분한 무료 기간을 드립니다 — 직접 평가하고 답해 보세요: [얼마나 멀리 갈 수 있을까요?](https://www.gh555.com/qd)

<h2 align="center">비교</h2>

| 비교 항목 | 주류 솔루션 | qd (qqqide) |
| --- | --- | --- |
| 출신 | 플러그인 기생 / fork VSCodium(코어는 손댈 수 없음) | 자체 개발 코어, 모든 표준을 0에서 설계 |
| 컨텍스트 | 블랙박스, 사용자에게 통치권 없음 | 투명, 통치에 참여 가능 |
| 이력 자산 | 「원료」가 없음 | 원료급 자산 ＋ 오프라인 전역 검색으로 임의의 과거 작업 즉시 복원 |
| 멀티태스킹 | 대화 하나에 선 하나 | 세 패널(삼통) 네이티브 일체 · 진짜 병렬 |
| 형태 | 호스트에 묶여 점점 무거워짐 | 독립 앱 · 약 1/10 리소스 점유 · 포터블 |
| 귀속 | 데이터가 계정을 따라감 | 자산이 사람을 따라가고, 오프라인 사용 가능 |

<h2 align="center">아키텍처</h2>

qqqide는 4계층 데스크톱 시스템입니다:

| 계층 | 디렉터리 | 역할 |
| --- | --- | --- |
| 런처 | *(별도 배포)* | 초소형 네이티브 런처: 디스패치, 검증된 원자적 자동 업데이트 |
| 셸 | `shell/` | Electron 메인 프로세스(TypeScript → esbuild): 창, IPC 브리지, 프로세스 및 컴포넌트 관리 |
| 러너 | `ghrun/` | Rust 프로세스 러너: 명령당 프로세스 하나, 커널 수준 리소스 제한, 정체 감시 |
| 페이로드 | `server-app/` | IDE 본체: UI, 편집기, AI 패널, 내장 컴포넌트(핫 리로드 가능) |

Electron은 의도적으로 **22.3.27**에 고정되어 있습니다 — Windows 7 SP1에서 실행되는 마지막 계열이기 때문입니다. 그에 따르는 트레이드오프와 보완 방어책은 `SECURITY.md`에 기록되어 있습니다.

<h2 align="center">저장소 구성</h2>

```
shell/            Electron 메인 프로세스 소스(TypeScript)
server-app/       IDE 페이로드: core, AI 패널, 편집기, goods, locales(13개 언어)
ghrun/            Rust 프로세스 러너 + 감시 소스
shell-build/      빌드 스크립트: esbuild 번들링, 개발 서버, 패키징
engines/          컴포넌트 매니페스트 + 사전 빌드 바이너리(프로세스 러너, ripgrep) + Python 브리지
assets/           앱에 포함된 VC++ 런타임 DLL(Windows 7 호환)
ci/               정적 검사(node --check)와 단위 테스트(node:test)
docs/             용어집, 공개 문서, papers/ (설계·논문, 특허, 소프트웨어 저작권), guides/ (사용 안내)
.github/          CI 워크플로
```

<h2 align="center">빌드 및 테스트</h2>

요구 사항: **Node.js ≥ 16**(CI는 Node 20), npm. 제품은 Windows를 대상으로 하며 빌드 스크립트는 Windows, Linux, macOS에서 실행됩니다.

```bash
npm ci              # 개발 도구 체인 설치(esbuild, TypeScript, …)
npm run build       # shell/*.ts → shell-out/ 번들(esbuild)
npm test            # 단위 테스트(node:test) — 인코딩 머신, 버전 비교, cmd 토크나이저, …
npm run check       # 로컬 전체 게이트: 구문 + 타입 + 테스트
npm run lint        # ESLint(규칙 3개, 경고만)로 페이로드 검사
npm run smoke       # 엔드투엔드 스모크: 부팅 → 프로브 → 종료(격리된 임시 데이터 디렉터리, 실패 시 비정상 종료 코드)
npm run dev         # 개발 루프: esbuild watch + 개발 서버 + Electron
```

`npm test`가 다루는 것은 단순히 이상 동작이 아니라 데이터를 손상시키는 부분들입니다: 텍스트 인코딩 머신(BOM / 엄격 UTF-8 / GBK), Windows 명령 토크나이저(따옴표 분할 / 배열 형식 spawn 라우팅), 시맨틱 버전 비교, `.gitignore` 프로브 파서, 그리고 다중 인스턴스 창 편대의 병합 규칙. CI(`.github/workflows/static-checks.yml`)는 푸시할 때마다 구문 게이트, `tsc --noEmit`, 테스트 스위트, 경고 전용 lint를 실행합니다. `npm run smoke`는 격리된 임시 데이터 디렉터리에서 실제 셸을 번들 webapp에 연결해 부팅하고, 렌더러 준비 신호를 기다린 뒤, IPC로 preload 브리지를 프로브하고 상태 코드로 종료합니다 — CI(`.github/workflows/smoke.yml`)도 푸시할 때마다 이것을 실행합니다.

<h2 align="center">이 저장소에 의도적으로 넣지 않은 것</h2>

공개 트리를 검토 가능하게 유지하기 위해 다음 부분은 저장소 밖에 있습니다:

| 부분 | 이유 |
| --- | --- |
| `launcher/` | 네이티브 런처는 바이너리로 배포되며 소스는 별도로 관리 |
| `op/`, `tools/`, `proxy/` | 내부 번역 파이프라인, 릴리스 도구, 네트워크 보조 |
| `do/` | 내부 엔지니어링 문서 |
| 빌드 산출물 | `shell-out/`, 패키지 결과물, 릴리스 산출물은 커밋되지 않음 |

그 때문에 이 저장소는 한 번의 명령으로 배포 제품을 재현하는 완전한 레시피가 아닙니다 — 읽고 감사할 수 있는 코어(셸 + 페이로드 + 러너 + 빌드 스크립트)이며, 업데이트 무결성 경로가 모두 보입니다.

<h2 align="center">보안 및 개인정보</h2>

- `SECURITY.md` — 위협 모델, 갖춘 방어선(서명된 업데이트, 내비게이션 강화, 원자적 쓰기), 그리고 알려진 트레이드오프(로컬 콘텐츠에 대해 `webSecurity`/`sandbox`를 완화한 이유, Electron 22인 이유).
- `PRIVACY.md` — 원격 측정 필드 클래스의 정확한 정의(집계 카운터와 환경 정보만; 파일 내용, 프롬프트, 키 입력은 결코 포함하지 않음)와 프로젝트·클립보드 데이터가 순전히 로컬에 있다는 점.
- `secret-guard` — 커밋 전에 잘 알려진 자격 증명 형식을 탐지하는 옵션형 로컬 스캐너.

보안 제보를 환영합니다: 비공개 채널은 `SECURITY.md`에 있습니다.

<h2 align="center">기여</h2>

**외부 풀 리퀘스트는 열려 있습니다.** 버그 신고, 수정, 문서, 테스트, 번역 수정 모두 환영합니다. `qq` 대상 PR은 영업일 기준 3일 이내에 검토합니다. `CONTRIBUTING.md`부터 시작하세요. 누가 어떤 영역을 유지보수하는지는 `TEAM.md`에 있습니다.

보안 제보는 `SECURITY.md`의 비공개 채널로 — 이런 문제로 공개 이슈를 열지 마세요.

용어(`floor`, `house`, `goods`, `qgs`, …)가 낯설다면 `docs/GLOSSARY.md`를 보세요. 페이로드의 모듈 수준 지도와 전역 통합 지점은 `docs/MODULE-MAP.md`에 있습니다.

<h2 align="center">라이선스</h2>

**소스 코드 공개 및 감사 가능 — 오픈 소스 라이선스는 아닙니다.** 개인 학습, 연구, 보안 / 감사 검토를 위해 코드를 보고 복제할 수 있습니다. 상업적 사용, 재배포, 포크 / 미러, 파생 저작물, 그리고 본 제품의 UI / 트레이드 드레스 모방은 허용되지 않습니다. 전체 조건: `LICENSE`.

<h2 align="center">연락처</h2>

- 공식 사이트: <https://www.gh555.com/qd> · 다운로드: <https://www.gh555.com/dl/qqqide>
- 개발 진행 상황(2026.05.16부터): <https://github.com/gh555com/qqq/discussions/7>
- 변경 로그: <https://www.gh555.com/gaea/d/qqqide#changelog>
- 이메일: **info@gh555.com**(일반) · **29492511@qq.com**(보안)

<p align="center">
쓰촨 드림 테크놀로지 유한회사 · 중국 청두
</p>

<sub id="fn1">[1] 적은 것이 곧 많음입니다(Less is more). 우리에게 정말 필요한 것은 가장 깔끔하고 모델 본연의 능력을 가장 잘 끌어내는 기반뿐입니다. 그 기반이 있으면 무엇이든 할 수 있습니다. qqqide에는 편집기, 특허 출원 중인 버전 관리자 등 모든 의존성이 내장되어 바로 쓸 수 있습니다.</sub>

<sub id="fn2">[2] 장부 확인을 쉽게 하기 위해 서버는 사용자 질문의 앞부분(헤더)만 보관합니다. 한편 사용자가 직접 저장을 요청한 경우(「공유」 등)에는 사용자의 지시에 따라서만 서버가 보관합니다.</sub>

<sub id="fn3">[3] 본질적으로 말해, qqqide는 중국 공안의 관할 아래에 있는, 여러분이 사용할 수 있는 유일한 IDE일 수 있습니다.</sub>

<sub id="fn4">[4] 스스로 놓치는 것을 택하지 않는 한, 당신은 곧 자신의 집에서 자신에게 그렇게 하게 될 것입니다.</sub>

<sub>키워드: AI IDE, 포터블 IDE, WYSIWYG 붙여넣기, 이미지 붙여넣기, 파일 탐색기, 리치 미디어, Markdown 미리보기, 미디어 미리보기, 타임라인, diff, 암호화 업데이트, Ed25519, 편집기, Windows 7, 전체 기록 검색, 5단계 주소 지정, 이미지 붙여넣기, 파일 관리자, 미리보기, ファイルマネージャー, Bild einfügen, Вставить изображение, لصق الصورة, Pegar imagen, Coller une image, Colar imagem, छवि चिपकाएं, Dán hình ảnh</sub>
