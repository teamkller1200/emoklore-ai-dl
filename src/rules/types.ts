export type AllocatableAbilityKey =
  | '身体'
  | '器用'
  | '精神'
  | '五感'
  | '知力'
  | '魅力'
  | '社会';

export type AbilityKey = AllocatableAbilityKey | '運勢';

export type Abilities = Record<AbilityKey, number>;

export type SkillGroup = '調査' | '知覚' | '交渉' | '情報' | '運動' | '生存' | '特殊';

export type SkillKind = 'base' | 'normal' | 'ex' | 'resonance';

export type SkillFormula = 'ability' | 'ability+level' | 'ceil(ability/2)' | 'strength';

export type DamageKind = 'melee_d3' | 'ogi_d6' | 'ranged_flat';

export interface SkillDef {
  id: string;
  name: string;
  group: SkillGroup;
  kind: SkillKind;
  abilities: AbilityKey[];
  formula: SkillFormula;
  named: boolean;
  uniquePerCharacter: boolean;
  baseSkill: string | null;
  evasionCountByLevel?: boolean;
  addsToMeleeDamage?: boolean;
  damageKind?: DamageKind;
  canSubstituteUnconsciousness?: boolean;
  canPreventCardiacArrest?: boolean;
  canHealHp?: boolean;
  canRevive?: boolean;
}

export interface CharacterSkill {
  skillId: string;
  level: number;
  chosenAbility?: AbilityKey;
  specialty?: string;
}

export type EmotionCategory = '欲望' | '情念' | '理想' | '関係' | '傷';

export interface EmotionDef {
  name: string;
  category: EmotionCategory;
}

export interface ResonanceEmotions {
  surface: string;
  back: string;
  roots: string;
}

export type EmotionMatch = 'exact' | 'roots_category' | 'none';

export type CheckOutcome =
  | 'fumble'
  | 'failure'
  | 'single'
  | 'double'
  | 'triple'
  | 'miracle'
  | 'catastrophe';

export interface CheckResult {
  numDice: number;
  threshold: number;
  dice: number[];
  criticals: number;
  hits: number;
  fumbles: number;
  successes: number;
  outcome: CheckOutcome;
  outcomeLabel: string;
  requiredSuccesses: number;
  passed: boolean;
  zeroDiceFumble: boolean;
}

export type OpposedWinner = 'attacker' | 'defender' | 'draw';

export interface OpposedResult {
  attacker: CheckResult;
  defender: CheckResult;
  winner: OpposedWinner;
}

export interface ResonanceResult {
  match: EmotionMatch;
  check: CheckResult;
  previousLevel: number;
  newLevel: number;
  increased: boolean;
  howling: boolean;
  deviated: boolean;
}

export interface PossessionResult {
  match: EmotionMatch;
  check: CheckResult;
  previousLevel: number;
  newLevel: number;
  howling: false;
  deviated: boolean;
  needsResistanceCheck: boolean;
  canVoluntarilySurrender: boolean;
}

export type Condition = '気絶' | '失神' | '心肺停止' | '死亡' | '逸脱' | '憑依';

export interface CharacterStatus {
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  resonanceLevel: number;
  konjoLevel: number;
  conditions: Condition[];
}

export interface EchoEntry {
  id: string;
  scenarioName: string;
  emotion: string;
  used: boolean;
}

export interface RoundParticipant {
  id: string;
  name: string;
  initiative: number;
  tieBreaker: number[];
  crisisSenseLevel: number;
  reactionFocus: boolean;
  maxEvasions: number;
  remainingEvasions: number;
  state: 'active' | 'acted' | 'waiting' | 'passed' | 'reaction_focus';
}

export interface RoundState {
  round: number;
  initiativeAbility: AbilityKey;
  plusSkillId: string | null;
  participants: RoundParticipant[];
  turnOrder: string[];
  waitingOrder: string[];
  currentIndex: number;
  ended: boolean;
}

export interface ValidationIssue {
  field: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  maxHp: number;
  maxMp: number;
  spentSkillPoints: number;
  remainingSkillPoints: number;
}

export type Rng = (sides: number) => number;
