import test from 'node:test'
import assert from 'node:assert/strict'
import { buildEpiKitRows, buildEpiSheetRows, catalogRowsForTarget, createEpiMovementLookup, findEpiAlternativePeriod, matchesEpiAlternative, matchesHistoricalEpiDelivery, movementPersonMatches } from '../src/utils/epiSheet.js'

test('ficha de EPI usa somente saídas da pessoa e extrai os campos da variação', () => {
  const person = { id: 'p1', name: 'João da Silva' }
  const movements = [
    { id: '2', type: 'saida', requestedByPersonId: 'p1', itemGroup: 'EPI', itemName: 'Protetor auditivo', qty: 1, date: '2026-07-13T12:00:00Z', variationValues: { Tamanho: '42', CA: '26.092' }, note: 'Histórico importado da planilha, linha 2033. Produto: Protetor auditivo.' },
    { id: '1', type: 'saida', requestedBy: 'Joao da Silva', itemGroup: 'EPI', itemName: 'Uniforme polo', qty: 3, date: '2026-07-12T12:00:00Z', variationExtras: { Marca: 'Colorindo', Modelo: 'Polo', Tamanho: 'M' }, note: 'Troca de tamanho.' },
    { id: '3', type: 'entrada', requestedByPersonId: 'p1', itemGroup: 'EPI', itemName: 'Ignorar', qty: 1, date: '2026-07-14T12:00:00Z' },
    { id: '4', type: 'saida', requestedByPersonId: 'p1', itemGroup: 'Ferramentas', itemName: 'Ignorar', qty: 1, date: '2026-07-14T12:00:00Z' },
  ]

  assert.equal(movementPersonMatches(movements[1], person), true)
  assert.deepEqual(buildEpiSheetRows(movements, person), [
    { id: '1', quantity: 3, description: 'Uniforme polo / Colorindo / Polo', size: 'M', ca: '', date: '2026-07-12T12:00:00Z', observation: '' },
    { id: '2', quantity: 1, description: 'Protetor auditivo', size: '42', ca: '26.092', date: '2026-07-13T12:00:00Z', observation: '' },
  ])
})

test('kit do cargo preserva quantidade e exige escolha quando ha varias variacoes', () => {
  const items = [
    { id: 'mask', name: 'Mascara', group: 'EPI' },
    { id: 'boot', name: 'Botina', group: 'EPI' },
    { id: 'inactive', name: 'EPI inativo', group: 'EPI', active: false },
  ]
  const variations = [
    { id: 'mask_m', itemId: 'mask', values: { Tamanho: 'M' } },
    { id: 'mask_g', itemId: 'mask', values: { Tamanho: 'G' } },
    { id: 'boot_42', itemId: 'boot', values: { Tamanho: '42' } },
    { id: 'inactive_1', itemId: 'inactive', values: {} },
  ]
  const rules = [
    { id: 'r1', targetType: 'item', targetKey: 'mask', targetLabel: 'Mascara', quantity: 4 },
    { id: 'r2', targetType: 'variacao', targetKey: 'boot_42', targetLabel: 'Botina 42', quantity: 1 },
    { id: 'r3', targetType: 'item', targetKey: 'inactive', targetLabel: 'EPI inativo', quantity: 1 },
  ]

  assert.deepEqual(buildEpiKitRows(rules, items, variations), [
    { id: 'rule:r1', ruleId: 'r1', targetType: 'item', targetKey: 'mask', targetLabel: 'Mascara', quantity: 4, itemId: '', variationId: '' },
    { id: 'rule:r2', ruleId: 'r2', targetType: 'variacao', targetKey: 'boot_42', targetLabel: 'Botina 42', quantity: 1, itemId: 'boot', variationId: 'boot_42' },
  ])
})

test('indice de saidas de EPI preserva vinculos por ID e nome e a ordem do historico', () => {
  const movements = [
    { type: 'saida', requestedBy: 'Ana Sa' },
    { type: 'saida', requestedByPersonId: 'b', requestedBy: 'Ana Sa' },
    { type: 'entrada', requestedByPersonId: 'a', requestedBy: 'Ana Sa' },
    { type: 'saida', requestedByPersonId: 'a', requestedBy: 'Nome anterior' },
    { type: 'saida', requestedBy: 'ANA SA' },
  ]
  const lookup = createEpiMovementLookup(movements)
  for (const person of [{ id: 'a', name: 'Ana Sá' }, { id: 'b', name: 'Outra' }, { id: 'c', name: 'Ausente' }]) {
    assert.deepEqual(lookup(person), movements.filter(movement => movementPersonMatches(movement, person)))
  }
})

test('abafador aprovado aparece na mesma regra e exige a variação e o CA registrados', () => {
  const items = [{ id: 'plug' }, { id: 'concha' }]
  const variations = [
    { id: 'plug_ok', itemId: 'plug', values: { CA: '10.043' } },
    { id: 'plug_outro', itemId: 'plug', values: { CA: '5.674' } },
    { id: 'concha_ok', itemId: 'concha', values: { CA: '48.054' } },
    { id: 'concha_outro', itemId: 'concha', values: { CA: '48.054' } },
  ]
  const alternative = { variationId: 'concha_ok', itemId: 'concha', ca: '48054' }
  const rule = { id: 'ruido', targetType: 'item', targetKey: 'plug', allowedCas: ['10043'], alternative }
  assert.deepEqual(catalogRowsForTarget(items, variations, rule).map(row => row.variation.id), ['plug_ok', 'concha_ok'])
  const kit = buildEpiKitRows([rule], items, variations)
  assert.equal(kit.length, 1)
  assert.deepEqual(kit[0].alternative, alternative)
  assert.equal(kit[0].variationId, '')
  assert.equal(matchesEpiAlternative(alternative, 'concha_ok', 'concha', { CA: '48.054' }), true)
  assert.equal(matchesEpiAlternative(alternative, 'concha_ok', 'concha', { CA: '5.674' }), false)
  assert.equal(matchesEpiAlternative(alternative, 'concha_outro', 'concha', { CA: '48.054' }), false)
  const itemPeriod = { targetType: 'item', targetKey: 'concha', days: 180, active: true }
  const variationPeriod = { targetType: 'variacao', targetKey: 'concha_ok', days: 240, active: true }
  assert.equal(findEpiAlternativePeriod(alternative, [itemPeriod, variationPeriod]), variationPeriod)
  assert.equal(findEpiAlternativePeriod(alternative, [itemPeriod, { ...variationPeriod, active: false }]), itemPeriod)
  assert.equal(findEpiAlternativePeriod(alternative, [{ ...itemPeriod, targetKey: 'plug' }]), null)
})

test('a variação de transição só conta para retiradas anteriores à troca', () => {
  const historicalAlternative = { variationId: 'old', itemId: 'old_glove', ca: '16311', before: '2026-12-03T14:30:33.047Z' }
  const delivery = { type: 'saida', variationId: 'old', itemId: 'old_glove', variationValues: { CA: '16.311' }, date: '2026-10-26T03:00:00.000Z' }
  assert.equal(matchesHistoricalEpiDelivery(historicalAlternative, delivery), true)
  assert.equal(matchesHistoricalEpiDelivery(historicalAlternative, { ...delivery, date: historicalAlternative.before }), false)
  assert.equal(matchesHistoricalEpiDelivery(historicalAlternative, { ...delivery, variationValues: { CA: '16.312' } }), false)
  assert.equal(matchesHistoricalEpiDelivery(historicalAlternative, { ...delivery, type: 'entrada' }), false)
  const rule = { targetType: 'item', targetKey: 'current_glove', historicalAlternative }
  const items = [{ id: 'old_glove' }, { id: 'current_glove' }]
  const variations = [{ id: 'old', itemId: 'old_glove' }, { id: 'current', itemId: 'current_glove' }]
  assert.deepEqual(catalogRowsForTarget(items, variations, rule).map(row => row.variation.id), ['current'])
})
