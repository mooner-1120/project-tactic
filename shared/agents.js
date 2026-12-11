// 요원 데이터 (기획서 8.2). kind: buy(라운드마다 구매) / free(쿨타임 충전) / ult(궁극기 포인트)

export const AGENTS = {
  volt: {
    id: 'volt', name: '볼트', role: '돌파형', color: '#ffb020',
    desc: '진입과 교전을 주도하는 돌파형 요원.',
    abilities: {
      Q: { id: 'flash', name: '섬광탄', kind: 'buy', price: 250, max: 2, desc: '던진 뒤 짧게 떠올라 터지는 섬광. 바라보는 적의 시야를 가린다.' },
      E: { id: 'dash', name: '대시', kind: 'free', max: 1, cooldown: 15, desc: '바라보는 방향으로 짧게 돌진.' },
      C: { id: 'barrier', name: '방탄 쉴드', kind: 'buy', price: 300, max: 1, desc: '총알을 막는 방벽 설치 (파괴 가능, 20초).' },
      X: { id: 'overdrive', name: '오버드라이브', kind: 'ult', cost: 6, desc: '10초간 이동·연사·재장전 속도 증가. 킬 시 3초 연장.' },
    },
  },
  radar: {
    id: 'radar', name: '레이다', role: '정보형', color: '#2ee6c8',
    desc: '적 위치를 밝혀내는 정보형 요원.',
    abilities: {
      Q: { id: 'drone', name: '드론', kind: 'buy', price: 300, max: 1, desc: '전방으로 날아가며 주변 적을 표식하는 정찰 드론 (사격으로 파괴 가능).' },
      E: { id: 'sonar', name: '소나 펄스', kind: 'free', max: 1, cooldown: 30, desc: '반경 22m 내 적 위치를 벽 너머로 2.5초간 표시.' },
      C: { id: 'tracker', name: '추적탄', kind: 'buy', price: 200, max: 2, desc: '맞은 적을 6초간 하이라이트.' },
      X: { id: 'scan', name: '전장 스캔', kind: 'ult', cost: 7, desc: '맵 전체의 적 위치를 두 번 표시.' },
    },
  },
  mist: {
    id: 'mist', name: '미스트', role: '제어형', color: '#a98bff',
    desc: '연막으로 시야를 통제하는 제어형 요원.',
    abilities: {
      Q: { id: 'smoke', name: '연막탄', kind: 'buy', price: 100, max: 2, desc: '조준 지점에 15초 연막 (동시 최대 2개).' },
      E: { id: 'smokeMove', name: '연막 이동', kind: 'free', max: 1, cooldown: 6, desc: '조준에 가장 가까운 내 연막을 조준 지점으로 이동.' },
      C: { id: 'cloud', name: '시야 차단 구름', kind: 'buy', price: 200, max: 1, desc: '짧은 시간 넓은 범위를 가린다.' },
      X: { id: 'smokeWall', name: '대형 연막벽', kind: 'ult', cost: 7, desc: '바라보는 방향으로 긴 연막벽 생성.' },
    },
  },
  guard: {
    id: 'guard', name: '가드', role: '수호형', color: '#7ed957',
    desc: '지역을 지키고 아군을 보조하는 수호형 요원.',
    abilities: {
      Q: { id: 'tripwire', name: '트립 와이어', kind: 'buy', price: 200, max: 2, desc: '벽에 설치. 적이 건드리면 위치 노출 + 감속.' },
      E: { id: 'heal', name: '응급 힐', kind: 'free', max: 1, cooldown: 35, desc: '조준한 아군(없으면 자신)을 4초간 60 회복.' },
      C: { id: 'turret', name: '자동 터렛', kind: 'buy', price: 400, max: 1, desc: '정면 120° 안의 적을 사격하는 터렛 (파괴 가능).' },
      X: { id: 'sanctuary', name: '방호 구역', kind: 'ult', cost: 7, desc: '12초간 반경 8m 안 아군이 받는 피해 50% 감소.' },
    },
  },
};

export const AGENT_LIST = Object.values(AGENTS);
