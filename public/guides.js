// Step-by-step picture guides. The pictures are simplified drawings of the real screens.
export const SHORTCUT_NAME = '오늘 운동';
export const SHORTCUT_RUN_URL = `shortcuts://run-shortcut?name=${encodeURIComponent(SHORTCUT_NAME)}`;
export const AISTUDIO_KEY_URL = 'https://aistudio.google.com/apikey';

const hl = (inner) => `<span class="hl">${inner}</span>`;
const mock = (top, body) => `<div class="mock" aria-hidden="true">${top ? `<div class="mock-top">${top}</div>` : ''}<div class="mock-body">${body}</div></div>`;
const copyIcon = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="4.5" y="4.5" width="8" height="8" rx="1.5"/><path d="M9.5 2.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5"/></svg>';
const action = (name, params = '') => `<div class="mock-action"><span>${name}</span>${params}</div>`;

const GUIDES = {
  key: {
    title: 'AI 키 등록하기',
    intro: '처음 한 번만 하면 돼요. 구글 계정만 있으면 무료예요. 아이폰에서 그대로 따라 하세요.',
    steps: [
      {
        text: '아래 <b>AI Studio 열기</b> 버튼을 누르고, 쓰고 있는 <b>구글 계정으로 로그인</b>하세요. 처음이면 약관 동의 화면이 나와요. 확인하고 동의하면 돼요.',
        art: mock('accounts.google.com', `<b class="center">Google 로그인</b><span class="mock-input">이메일 또는 휴대전화</span><span class="right">${hl('<span class="mock-btn blue">다음</span>')}</span>`),
      },
      {
        text: '<b>API 키</b> 화면이 열려요. 목록이 비어 있으면 오른쪽 위 <b>API 키 만들기</b>를 누르세요. 프로젝트를 고르라고 하면 기본값 그대로 두고 만들면 돼요. 목록에 이미 키가 있으면 다음 단계로 가세요.',
        art: mock('aistudio.google.com/apikey', `<div class="mock-row"><b>API 키</b>${hl('<span class="mock-btn">API 키 만들기</span>')}</div><div class="mock-line"></div><div class="mock-line short"></div>`),
      },
      {
        text: '목록의 키 줄에서 <b>복사 아이콘</b>(네모 두 개 겹친 모양)을 누르세요. 화면에 보이는 <b>…Zv9w</b> 같은 글자를 길게 눌러 복사하면 키 일부만 복사돼서 실패해요.',
        art: mock('aistudio.google.com/apikey', `<div class="mock-row mock-card"><span><b>…Zv9w</b><small>Default Gemini API Key</small></span><span><small>결제 설정</small><small>무료 등급</small></span><span class="icons">${hl(`<span class="icon">${copyIcon}</span>`)}<span class="icon">$</span><span class="icon">⋮</span></span></div>`),
      },
      {
        text: '<b>결제 설정</b>은 누르지 마세요. 무료 등급 그대로 두면 한도를 넘어도 돈이 나가지 않아요.',
        art: '',
      },
      {
        text: '왼쪽 위 <b>완료</b>를 눌러 다이어트 앱으로 돌아와요. AI 키 칸의 <b>붙여넣기</b>를 누르고, <b>키 저장</b>을 누르세요. <b>"등록돼 있어요"</b>가 보이면 끝이에요.',
        art: mock('', `<b>AI 키 (Gemini)</b><div class="mock-row"><span class="mock-input grow">••••••••••••</span>${hl('<span class="mock-btn">붙여넣기</span>')}</div><span>${hl('<span class="mock-btn green">키 저장</span>')}</span>`),
      },
    ],
    footer: `<a class="btn primary" href="${AISTUDIO_KEY_URL}" target="_blank" rel="noopener">AI Studio 열기</a>`,
  },
  shortcut: {
    title: '운동 칼로리 단축어 만들기',
    intro: '애플 건강 앱의 오늘 활동 칼로리를 복사해 오는 단축어예요. 한 번만 만들어 두면 돼요. iOS 버전에 따라 이름이 조금 다를 수 있는데, 검색창에 "건강", "통계", "클립보드"만 쳐도 찾을 수 있어요.',
    steps: [
      {
        text: '아이폰 기본 앱 <b>단축어</b>를 열고, 아래 <b>단축어</b> 탭에서 오른쪽 위 <b>+</b>를 누르세요.',
        art: mock('단축어', `<div class="mock-row"><b>모든 단축어</b>${hl('<span class="mock-btn round">+</span>')}</div><div class="mock-row"><span class="mock-tile"></span><span class="mock-tile"></span></div>`),
      },
      {
        text: '아래 검색창(<b>앱 및 동작 검색</b>)을 누르고 <b>건강</b>을 입력한 뒤, 목록에서 <b>건강 샘플 찾기</b>를 누르세요.',
        art: mock('새로운 단축어', `<span class="mock-input">🔍 건강</span>${hl('<span class="mock-item">❤️ 건강 샘플 찾기</span>')}<span class="mock-item dim">❤️ 건강 샘플 기록하기</span>`),
      },
      {
        text: '추가된 동작에서 파란 글씨 <b>유형</b>을 눌러 <b>활동 에너지</b>를 고르세요. 그다음 <b>필터 추가</b>를 눌러 <b>시작 날짜</b> · <b>오늘임</b>이 되게 하세요.',
        art: mock('새로운 단축어', action('건강 샘플 찾기', `<div class="mock-param">${hl('<span>유형 · <b>활동 에너지</b></span>')}</div><div class="mock-param">${hl('<span>시작 날짜 · <b>오늘임</b></span>')}</div>`)),
      },
      {
        text: '같은 동작의 아래쪽에서 <b>단위</b>는 <b>kcal</b>, <b>다음으로 그룹화</b>는 <b>일</b>로 맞추세요.',
        art: mock('새로운 단축어', action('건강 샘플 찾기', `<div class="mock-param">${hl('<span>단위 · <b>kcal</b></span>')}</div><div class="mock-param">${hl('<span>다음으로 그룹화 · <b>일</b></span>')}</div>`)),
      },
      {
        text: '다시 검색창에 <b>통계</b>를 입력해 <b>통계 계산</b>을 추가하세요. 계산 방식이 "평균"으로 되어 있으면 눌러서 <b>합계</b>로 바꾸세요.',
        art: mock('새로운 단축어', `${action('건강 샘플 찾기')}${action('통계 계산', `<div class="mock-param">${hl('<span><b>합계</b></span>')}</div>`)}`),
      },
      {
        text: '검색창에 <b>클립보드</b>를 입력해 <b>클립보드에 복사</b>를 추가하세요.',
        art: mock('새로운 단축어', `${action('건강 샘플 찾기')}${action('통계 계산')}${hl(action('클립보드에 복사'))}`),
      },
      {
        text: `맨 위 이름(<b>새로운 단축어</b>)을 누르고 <b>이름 변경</b>을 눌러 <b>${SHORTCUT_NAME}</b>으로 바꾼 뒤 <b>완료</b>를 누르세요. 띄어쓰기까지 똑같아야 앱의 '단축어 실행' 버튼이 작동해요.`,
        art: mock('', `<div class="mock-row">${hl(`<b>${SHORTCUT_NAME}</b>`)}<span class="mock-btn">완료</span></div>`),
      },
      {
        text: '처음 실행할 때 건강 데이터 접근을 물어보면 <b>허용</b>을 누르세요. 이제부터는 다이어트 앱 오늘 화면 운동 칸에서 <b>단축어 실행</b>을 누르고, 다시 다이어트 앱으로 돌아와 <b>붙여넣기</b>만 누르면 돼요.',
        art: mock('다이어트', `<div class="mock-row"><b>운동</b><span>${hl('<span class="mock-btn">단축어 실행</span>')} ${hl('<span class="mock-btn">붙여넣기</span>')}</span></div>`),
      },
    ],
    footer: `<a class="btn primary" href="${SHORTCUT_RUN_URL}">단축어 실행해 보기</a>`,
  },
};

export function guideHtml(kind) {
  const g = GUIDES[kind];
  return `<div class="guide">
    <h2>${g.title}</h2>
    <p class="muted">${g.intro}</p>
    <ol>${g.steps.map((s) => `<li><p>${s.text}</p>${s.art}</li>`).join('')}</ol>
    <div class="row">${g.footer}<button class="btn" data-act="close-dialog">닫기</button></div>
  </div>`;
}
