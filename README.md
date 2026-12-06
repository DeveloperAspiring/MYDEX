# Mydex

로컬 LLM 서버에 연결하는 Windows 데스크톱 개발 도구입니다. 계정 로그인 없이 프로젝트별 대화를 저장하고, 파일·셸·Git·로컬 에이전트·Chromium 도구를 사용할 수 있습니다. 독립적인 Mydex 화면과 공식 공개 Codex CLI 구성 요소를 사용합니다.

이 저장소에는 **소스와 빌드 명세**를 올립니다. 실행 파일·모델·개인 데이터는 포함하지 않고, 공개 런타임은 빌드 준비 단계에서 다운로드합니다.

## 기능

- 로컬 Responses API 주소·모델 설정, 실시간 답변과 추론/생성 상태, 중단.
- 프로젝트별 대화 저장·재개·검색·분기·내보내기와 이미지 첨부.
- 파일 읽기/수정, 명령 실행, Git, 로컬 스킬·MCP·에이전트 도구.
- 오른쪽 Chromium 패널과 웹 검색·본문 읽기·화면 관찰·클릭·입력·스크롤.
- 대화·프로젝트 삭제, 실행 중 작업 차단, 일부 파일 정리 재시도.

프로젝트 삭제는 앱 등록·소속 대화·자동 작업을 정리하며 **실제 프로젝트 폴더와 소스 파일은 보존**합니다. 백업·내보낸 파일·네이티브 SQLite 색인·사이트 쿠키·웹 설정은 삭제 범위에 포함하지 않습니다.

## 개발 환경

Windows x64, Node.js 22.13 이상과 npm, Git을 준비합니다. 검증한 개발용 Node 버전은 26.13.0입니다. node:sqlite의 플래그 없는 사용을 위해 22.13 이상이 필요합니다([Node.js 문서](https://nodejs.org/api/sqlite.html)). 빌드에는 Windows .NET Framework 4 계열 C# 컴파일러가 필요합니다. 테스트의 브라우저 시나리오에는 Chrome 또는 Edge가 필요합니다.

앱에서 추론할 때는 별도로 실행 중인 **로컬 Responses API 서버와 모델**이 필요합니다. 현재 `127.0.0.1`/`::1` 연결을 지원합니다. Chat Completions 전용 서버나 LAN 주소 직접 설정은 지원하지 않습니다. 서버가 실패해도 OpenAI 모델로 전환하지 않습니다.

## clone 후 실행

PowerShell에서 저장소 루트로 이동한 뒤 실행합니다.

```powershell
git clone <repository-url> Mydex
cd Mydex
npm run prepare:runtime
npm run build
npm start
```

`prepare:runtime`은 runtime-recipe/의 고정 URL·SHA-256과 npm lockfile에 맞춰 공개 바이너리와 의존성을 준비합니다. GitHub·Node.js·npm에 접속하는 **빌드 준비 작업**입니다. 모델 가중치는 받지 않습니다.

`build`는 소스와 입력을 분리해 `.build/` 안에 새 포터블 빌드를 만듭니다. 결과 위치는 `.build/latest-build.json`에 기록합니다. `start`는 그 EXE를 실행합니다. 첫 화면에서 자신의 서버 주소·모델 ID·프로젝트를 설정하세요. 생성되는 data는 개인 데이터이므로 Git에 올리지 않습니다.

## 테스트

런타임을 준비한 뒤 기본 검사를 실행합니다.

```powershell
npm test
```

네이티브 CLI까지 포함하는 검사는 빌드 후 실행합니다.

```powershell
$build = Get-Content .build/latest-build.json -Raw | ConvertFrom-Json
$env:MYDEX_ENGINE_EXE = Join-Path $build.directory 'resources/codex.exe'
$env:MYDEX_WEB_RUNTIME_DIR = Join-Path $build.directory 'resources/mydex-web'
npm test
```

환경이 준비되지 않은 검사는 skip될 수 있습니다. pass와 skip을 구분해 확인하세요. 테스트는 합성 API·임시 프로젝트를 사용하며, 실제 모델 품질과 사이트별 동작은 별도 검증이 필요합니다. `.github/workflows/`의 Windows CI는 검사를 수행하며 자동 게시를 하지 않습니다.

## 저장소 구성

```text
src/                 Electron·추론 연결·도구·저장 계층
ui/                  독립 데스크톱 화면과 테마
tests/               단위·통합 검사와 합성 fixture
scripts/             공개 입력 준비·빌드·실행 도구
runtime-recipe/      고정 다운로드 명세·npm lockfile·라이선스
.github/workflows/   Windows CI
.build/              생성물과 다운로드 — Git 제외
```

`.gitignore`는 생성된 빌드·node_modules·모델·키·쿠키·개인 설정과 대화를 제외합니다. 기존 개인용 Mydex의 data를 이 저장소에 복사하지 마세요. 설치된 Codex나 그 인증 정보를 빌드 입력으로 사용할 필요가 없습니다.

## Git에 올리기

Git 저장소를 새로 만드는 경우 아래 순서로 진행합니다. 이미 로컬 첫 커밋이 있다면 init/add/commit 단계를 생략할 수 있습니다. 주소에는 자신이 만든 원격 저장소 URL을 사용합니다.

```powershell
git init -b main
git add .
git diff --cached --stat
npm run check:repo
git commit -m "Initial Mydex source import"
git remote add origin <repository-url>
git push -u origin main
```

EXE와 ZIP을 공유하려면 Git 소스 이력에 추가하는 대신 별도의 배포 첨부 파일로 제공합니다. 이 프로젝트의 빌드 명령은 포터블 ZIP을 만들지만 원격 업로드를 자동으로 수행하지 않습니다.

## 라이선스와 제한

Mydex 고유 코드의 공개 오픈소스 라이선스는 아직 선택되지 않았습니다. 공개 저장소에 올리는 것과 재사용 라이선스를 부여하는 것은 별개입니다. [LICENSE-Mydex.txt](LICENSE-Mydex.txt)와 [제3자 고지](THIRD-PARTY-NOTICES.md)를 확인하세요. 포함된 공개 CLI·Electron·Node·npm 구성 요소의 라이선스는 각각 유지합니다.

설치 원본에서 추출한 화면 코드는 포함하지 않습니다. 공개 CLI 내부의 클라우드 관련 코드를 모두 물리적으로 삭제했다고 주장하지 않으며, 앱의 로컬 제공자 설정과 접근 보호를 유지합니다. 웹 기능을 켜면 방문 사이트와 검색 공급자에 접속합니다.

포터블 실행기는 코드 서명·설치 프로그램·자동 업데이트를 제공하지 않습니다. 프로젝트 삭제 후 저장소를 이전 0.12에서 직접 읽을 수 없어, 다운그레이드 시 삭제 전 개인 data 백업 복원이 필요합니다. 이후 대화도 백업 시점으로 돌아갑니다. 자세한 사용·삭제·배포 범위는 [DISTRIBUTION.md](DISTRIBUTION.md), 개발 규칙은 [CONTRIBUTING.md](CONTRIBUTING.md)를 확인하세요.
