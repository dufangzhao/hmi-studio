/** 可定制的原生菜单会把键盘焦点移到 option。外层弹窗应让菜单先处理 Esc。 */
export function isOpenSelectTarget(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  const select = target.closest('select')
  if (!select || select.multiple || select.size > 1) return false

  if (typeof CSS !== 'undefined' && CSS.supports?.('selector(select:open)')) {
    return select.matches(':open')
  }
  // 缺少 :open 时，只有菜单项上的按键能说明焦点已进入下拉菜单。
  return target.closest('option') !== null
}
