import { serializeCsv } from './csv.js'
import { catalogRowsForTarget, epiVariationCa, findEpiAlternativePeriod, isEpiCatalogItem } from './epiSheet.js'

const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })

function formatCaLabel(items, variations, target) {
  const compatible = catalogRowsForTarget(items, variations, { ...target, alternative: null })
  const catalogCas = compatible.flatMap(({ item, variation }) => {
    const ca = epiVariationCa(variation.values, variation.extras)
    return ca || isEpiCatalogItem(item) ? [ca] : []
  })
  const candidates = target.allowedCas ?? catalogCas
  const cas = [...new Set(candidates.filter(Boolean))].sort(collator.compare)
  if (candidates.includes('')) cas.push('CA pendente')
  return cas.join(' | ') || (compatible.length && !target.allowedCas ? 'Não se aplica' : 'Sem variação compatível')
}

export function epiPeriodCsv(rules, items, variations, periods = [], catalogPeriods = []) {
  const rows = rules.flatMap(rule => {
    const label = rule.targetLabel || rule.targetKey
    const caLabel = formatCaLabel(items, variations, rule)
    const status = rule.active ? 'Ativo' : 'Inativo'
    const role = rule.personId ? `${rule.roleName} (vínculo individual)` : rule.roleName
    const primary = { label, days: rule.days, caLabel, status, role }
    if (!rule.alternative) return [primary]
    const item = items.find(row => row.id === rule.alternative.itemId)
    const alternativeLabel = item ? [item.group, item.category, item.subcategory, item.name].filter(Boolean).join(' > ') : 'EPI alternativo'
    return [primary, {
      label: `${alternativeLabel} (alternativo)`,
      days: findEpiAlternativePeriod(rule.alternative, periods)?.days ?? null,
      caLabel: rule.alternative.ca,
      status,
      role,
    }]
  })
  for (const period of catalogPeriods) {
    rows.push({
      label: period.targetLabel || period.targetKey,
      days: period.days,
      caLabel: formatCaLabel(items, variations, period),
      status: period.active ? 'Ativo' : 'Inativo',
      role: 'Catálogo',
    })
  }

  const periodOrder = days => days > 0 ? days : Infinity
  rows.sort((a, b) =>
    periodOrder(a.days) - periodOrder(b.days) ||
    collator.compare(a.label, b.label) || collator.compare(a.caLabel, b.caLabel) ||
    collator.compare(a.role, b.role) || collator.compare(a.status, b.status)
  )
  return serializeCsv([
    ['Periodicidade (dias)', 'EPI', 'CAs aceitos', 'Cargo', 'Situação do vínculo'],
    ...rows.map(({ days, label, caLabel, role, status }) => [
      days === 0 ? 'Sem periodicidade' : days ?? 'Prazo a definir', label, caLabel, role, status,
    ]),
  ])
}
