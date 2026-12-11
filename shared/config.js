// 게임 규칙 / 경제 / 이동 수치. 모든 수치는 밸런싱 대상 (기획서 5, 7장).

export const RULES = {
  modes: {
    full: { label: '일반 경기 (13선승)', winsToMatch: 13, halfRounds: 12 },
    quick: { label: '빠른 경기 (5선승)', winsToMatch: 5, halfRounds: 4 },
  },
  buyTime: 30,
  roundTime: 100,
  coreTimer: 45,
  plantTime: 4,
  defuseTime: 7,
  defuseHalf: 3.5, // 절반 해체 체크포인트
  roundEndTime: 5,
  overtimeLead: 2,
  explosionRadius: 14,
  teamSize: 5,
};

export const ECONOMY = {
  start: 800,
  win: 3000,
  loss: 1900,
  lossStep: 500,
  lossMax: 2900,
  kill: 200,
  plant: 300,
  max: 9000,
  overtime: 5000,
};

/** 연패 보상: 1연패 1900, 2연패 2400, 3연패 이상 2900 */
export function lossReward(streak) {
  return Math.min(ECONOMY.loss + ECONOMY.lossStep * Math.max(0, streak - 1), ECONOMY.lossMax);
}

/** 매치 승자 판정 (연장전: 12:12 이후 2점 차) */
export function matchWinner(score, winsToMatch) {
  for (let t = 0; t < 2; t++) {
    const me = score[t], other = score[1 - t];
    if (me < winsToMatch) continue;
    if (other <= winsToMatch - 2) return t; // 정규 승리
    if (me - other >= RULES.overtimeLead) return t; // 연장 승리
  }
  return -1;
}

export const PLAYER = {
  hp: 100,
  maxArmor: 50,
  runSpeed: 5.4,
  walkSpeed: 2.9,
  crouchSpeed: 2.0,
  accel: 45, // 지상 가감속 (카운터 스트레이프가 의미 있도록 높게)
  airAccel: 6,
  jumpVel: 5.6,
  gravity: 16,
  height: 1.8,
  crouchHeight: 1.2,
  radius: 0.3,
  eye: 1.62,
  crouchEye: 1.05,
  accurateSpeed: 1.3, // 이 속도 이하면 이동 패널티 없음
  stepHeight: 0.45,
};

export const ARMOR = {
  armorLight: { id: 'armorLight', name: '경량 방어구', value: 25, price: 400 },
  armorHeavy: { id: 'armorHeavy', name: '중량 방어구', value: 50, price: 1000 },
};
export const ARMOR_ABSORB = 0.66;

/** 방어구 흡수 적용: 데미지의 66%를 방어구가 먼저 받는다. 반환 { hpDamage, armor } */
export function applyArmor(armor, amount) {
  const absorbed = Math.min(armor, amount * ARMOR_ABSORB);
  return { hpDamage: amount - absorbed, armor: armor - absorbed };
}

export const ULT_POINTS = { kill: 1, death: 1, objective: 1 };
