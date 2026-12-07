import { test, expect } from '@playwright/test'

async function login(page) {
  let response = await page.request.post('/api/auth/login', { data: { login: 'admin', pin: 'senha-browser-123' } })
  if (response.status() === 401) response = await page.request.post('/api/auth/login', { data: { login: 'admin', pin: 'admin123' } })
  expect(response.status()).toBe(200)
  const { user } = await response.json()
  if (user.mustChangePassword) expect((await page.request.put(`/api/auth/users/${user.id}`, { data: { pin: 'senha-browser-123' } })).status()).toBe(200)
}

test('entrada e saída mostram o saldo previsto, explicam o que falta e registram', async ({ page }) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await login(page)
  const create = async (url, data) => {
    const response = await page.request.post(url, { data })
    expect(response.ok(), await response.text()).toBe(true)
    return response.json()
  }
  const item = await create('/api/items', { name: 'Abraçadeira do formulário', group: 'Fixação', category: 'Abraçadeiras', unit: 'PC', attributes: ['Medida'] })
  const variation = await create('/api/items/variations', { itemId: item.id, values: { Medida: '150mm' }, stock: 0 })
  await create('/api/movements', { type: 'entrada', itemId: item.id, variationId: variation.id, itemName: item.name, qty: 100, stockCounts: { [variation.id]: 0 } })
  await create('/api/people', { name: 'Pessoa Do Formulário', registration: '990077' })
  await create('/api/destinations', { name: 'Destino do formulário' })
  const stock = async () => (await (await page.request.get('/api/items/variations')).json()).find(row => row.id === variation.id).stock
  const open = async type => {
    await page.goto(`/#/movimentacoes?subTab=${type}`)
    await expect(page.getByRole('heading', { name: type === 'saida' ? 'Registrar saída' : 'Registrar entrada', exact: true })).toBeVisible()
    await page.locator('.movement-search input').fill(item.name)
    await page.locator('.movement-result-button').click()
    await expect(page.getByLabel('Quantidade')).toBeFocused()
  }
  const summary = page.getByRole('complementary', { name: 'Material selecionado' })

  await open('saida')
  await page.getByLabel('Quantidade').fill('500')
  await expect(page.getByText('Só há 100 PC em estoque.')).toBeVisible()
  await page.getByLabel('Quantidade').fill('5')
  await expect(summary).toContainText('Depois da saída')
  await expect(summary).toContainText('95 PC')
  await page.screenshot({ path: test.info().outputPath('saida.png') })
  await page.getByRole('button', { name: 'Registrar saída', exact: true }).click()
  await expect(page.locator('.movement-form').getByText('Selecione quem retirou.')).toBeVisible()
  await page.getByRole('combobox', { name: 'Buscar pessoa cadastrada...' }).fill('Pessoa Do Form')
  await page.getByRole('option', { name: /Pessoa Do Formulário/ }).click()
  await page.getByRole('combobox', { name: 'Pesquisar destino...' }).fill('Destino do form')
  await page.getByRole('option', { name: /Destino do formulário/i }).first().click()
  await page.getByRole('button', { name: 'Registrar saída', exact: true }).click()
  await expect.poll(stock).toBe(95)

  await open('entrada')
  await page.getByLabel('Quantidade').fill('10')
  await expect(summary).toContainText('105 PC')
  await page.getByLabel('Fornecedor', { exact: true }).fill('Fornecedor do formulário')
  // Um clique basta para sair da lista de fornecedores.
  await page.getByLabel('Observação').click()
  await expect(page.getByLabel('Observação')).toBeFocused()
  await page.getByLabel('Documento', { exact: true }).selectOption('nf')
  await page.getByLabel('Número do documento').fill('1234')
  await page.getByRole('button', { name: 'Registrar entrada', exact: true }).click()
  await expect.poll(stock).toBe(105)
  expect(errors).toEqual([])
})
