import { ref } from 'vue'

/**
 * 办理席位：同一浏览器内可切换 经办 / 配制员 / 复核员。
 * 角色只用于留痕与界面引导；每个角色的办理动作本身都带显式 actor，
 * 因此即使不切换席位，按界面按钮完成整条流程也不会被权限拦住。
 */
export type RoleKey = 'handler' | 'preparer' | 'reviewer'

export interface RoleOption {
  key: RoleKey
  label: string
  actor: string
  hint: string
}

export const ROLE_OPTIONS: RoleOption[] = [
  { key: 'handler', label: '经办', actor: '经办', hint: '打开原质控、查询补证受理情况、继续原待核' },
  { key: 'preparer', label: '配制员', actor: '配制员', hint: '凭原始配制记录补录实际配制日期' },
  { key: 'reviewer', label: '复核员', actor: '复核员', hint: '认领补证、核验用液资格、交付读数' },
]

const ROLE_STORAGE_KEY = 'lab-analysis-desk:role'

function readInitialRole(): RoleKey {
  if (typeof window === 'undefined' || !window.localStorage) return 'handler'
  const saved = window.localStorage.getItem(ROLE_STORAGE_KEY) as RoleKey | null
  return ROLE_OPTIONS.some((r) => r.key === saved) ? (saved as RoleKey) : 'handler'
}

export const currentRole = ref<RoleKey>(readInitialRole())

export function setRole(key: RoleKey): void {
  currentRole.value = key
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(ROLE_STORAGE_KEY, key)
  }
}

export function roleOption(key: RoleKey = currentRole.value): RoleOption {
  return ROLE_OPTIONS.find((r) => r.key === key) ?? ROLE_OPTIONS[0]
}
