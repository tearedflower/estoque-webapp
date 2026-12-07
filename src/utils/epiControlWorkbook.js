import ExcelJS from 'exceljs'
import { variationAttributeRows } from './attributes.js'
import { epiControlRows } from './epiControlCsv.js'
import { epiQuantityKey } from './epiSheet.js'

const equipmentCollator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })

function wrappedLineCount(text, width) {
  return text.split('\n').reduce((total, paragraph) => {
    let lines = 1
    let used = 0
    for (const word of paragraph.trim().split(/\s+/).filter(Boolean)) {
      if (used && used + 1 + word.length > width) {
        lines++
        used = 0
      }
      if (word.length > width) {
        lines += Math.floor((word.length - 1) / width)
        used = 1 + (word.length - 1) % width
      } else {
        used += word.length + (used ? 1 : 0)
      }
    }
    return total + lines
  }, 0)
}

function addSheet(workbook, name, rows, widths, totalsFromColumn) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, showGridLines: true }] })
  sheet.columns = widths.map(width => ({ width }))
  sheet.addRows(rows)
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: rows.length, column: widths.length },
  }

  if (totalsFromColumn && rows.length > 1) {
    const dataRows = rows.slice(1)
    const totals = widths.map((_, index) => {
      if (index === 0) return 'Total para troca'
      if (index + 1 < totalsFromColumn) return null
      const column = sheet.getColumn(index + 1).letter
      return {
        formula: `SUBTOTAL(109,${column}2:${column}${rows.length})`,
        result: dataRows.reduce((sum, row) => sum + (row[index] ?? 0), 0),
      }
    })
    sheet.addRow(totals)
  }

  const edge = { style: 'thin', color: { argb: 'FFD8DEE6' } }
  const grid = { top: edge, right: edge, bottom: edge, left: edge }
  sheet.eachRow((row, rowNumber) => {
    const header = rowNumber === 1
    const emphasized = header || rowNumber > rows.length
    const background = emphasized ? 'FFE9EDF2' : rowNumber % 2 === 0 ? 'FFFFFFFF' : 'FFF2F6FA'
    const fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: background } }
    const font = { name: 'Calibri', size: 10, bold: emphasized, color: { argb: 'FF243243' } }
    let lineCount = 1

    for (const [index, columnWidth] of widths.entries()) {
      const cell = row.getCell(index + 1)
      cell.alignment = { vertical: 'top', wrapText: true }
      cell.border = grid
      cell.fill = fill
      cell.font = font
      if (typeof cell.value !== 'string') continue
      const width = columnWidth - (header ? 2 : 1)
      lineCount = Math.max(lineCount, wrappedLineCount(cell.value, width))
    }
    row.height = Math.max(emphasized ? 18 : 16, 12.5 * lineCount + 3)
  })

  return sheet
}

function addPendingSummarySheet(workbook, name, groups, byRole) {
  const labels = new Map()
  const quantitiesByGroup = groups.map(row => {
    const quantities = new Map()
    for (const epi of row.equipment) {
      const key = epiQuantityKey(epi)
      labels.set(key, epi.unit ? `${epi.label} (${epi.unit})` : epi.label)
      quantities.set(key, (quantities.get(key) || 0) + epi.quantity)
    }
    return quantities
  })
  const columns = [...labels].sort((a, b) => equipmentCollator.compare(a[1], b[1]))
  const rows = [
    ['Cargo', 'Setor', byRole ? 'Pessoas' : 'Pessoa', 'Pendências', ...columns.map(([, label]) => label)],
    ...groups.map((row, index) => [
      row.role, row.sector, byRole ? row.people.size : row.name, row.count,
      ...columns.map(([key]) => quantitiesByGroup[index].get(key) ?? null),
    ]),
  ]
  const widths = columns.map(([, label]) => Math.max(9, Math.min(13, Math.ceil(label.length / 3) + 2)))
  addSheet(workbook, name, rows, [28, 14, byRole ? 9 : 27, 11, ...widths], 4)
}

function asExcelDate(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
}

export function createEpiListWorkbook(records) {
  const workbook = new ExcelJS.Workbook()
  const sheet = addSheet(workbook, 'Lista', epiControlRows(records, asExcelDate),
    [30, 27, 16, 37, 30, 16, 16, 17, 15, 28, 30, 15, 15, 15, 35])
  sheet.getColumn(9).numFmt = 'dd/mm/yyyy'
  sheet.getColumn(14).numFmt = 'dd/mm/yyyy'
  return workbook
}

export function createEpiPendingWorkbook({ byRole, byPerson, details }) {
  const workbook = new ExcelJS.Workbook()
  workbook.calcProperties.fullCalcOnLoad = true
  addPendingSummarySheet(workbook, 'Resumo por cargo', byRole, true)
  addPendingSummarySheet(workbook, 'Pessoas por cargo', byPerson, false)

  const detailSheet = addSheet(workbook, 'Pendências detalhadas', [
    ['Cargo', 'Pessoa', 'Setor', 'EPI', 'Variação', 'CA cadastrado', 'Quantidade', 'Unidade', 'Observação', 'Situação', 'Vencimento'],
    ...details.map(({ person, sector, rule, epi, item, variation, status, dueDate }) => [
      person.role || 'Sem cargo', person.name, sector, epi.label,
      variationAttributeRows(item, variation).map(({ key, value }) => `${key}: ${value}`).join(' · '),
      epi.cas, Number(rule.quantity || 1), epi.unit, rule.observation, status, asExcelDate(dueDate),
    ]),
  ], [32, 31, 18, 31, 32, 19, 13, 11, 35, 15, 15])
  detailSheet.getColumn(11).numFmt = 'dd/mm/yyyy'
  return workbook
}
