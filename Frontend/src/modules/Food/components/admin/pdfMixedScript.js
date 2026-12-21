import { NotoSansDevanagariBase64 } from "../../../../utils/fonts/NotoSansDevanagari"

const DEVANAGARI_RE = /[\u0900-\u097F]/
const DEVANAGARI_SEGMENT_RE = /([\u0900-\u097F]+(?:\s+[\u0900-\u097F]+)*)/g

/**
 * Register NotoSansDevanagari on a jsPDF document while keeping built-in
 * `helvetica` active (NotoSansDevanagari lacks Latin A-Z / a-z glyphs).
 */
export function registerDevanagariFont(doc) {
  doc.addFileToVFS("NotoSansDevanagari.ttf", NotoSansDevanagariBase64)
  doc.addFont("NotoSansDevanagari.ttf", "NotoSansDevanagari", "normal")
  doc.addFont("NotoSansDevanagari.ttf", "NotoSansDevanagari", "bold")
  doc.setFont("helvetica", "normal")
}

/**
 * AutoTable hooks that render cells containing Devanagari text by splitting
 * each line into Latin (`helvetica`) and Devanagari (`NotoSansDevanagari`) runs.
 */
export function getMixedScriptAutoTableHooks(defaultFontSize = 7, defaultTextColor = [30, 30, 30]) {
  return {
    didParseCell: (data) => {
      if (data.section === "body" && Array.isArray(data.cell.text)) {
        const joined = data.cell.text.join("\n")
        if (DEVANAGARI_RE.test(joined)) {
          data.cell._mixedLines = [...data.cell.text]
        }
      }
    },
    willDrawCell: (data) => {
      if (data.cell._mixedLines) {
        data.cell.text = []
      }
    },
    didDrawCell: (data) => {
      const lines = data.cell._mixedLines
      if (!lines || lines.length === 0) return

      const cell = data.cell
      const doc = data.doc
      const fontSize = cell.styles.fontSize || defaultFontSize
      const lineHeightFactor = doc.getLineHeightFactor ? doc.getLineHeightFactor() : 1.15
      const lineHeight = (fontSize * lineHeightFactor) / doc.internal.scaleFactor
      const padLeft = cell.padding("left")
      const padTop = cell.padding("top")
      let y = cell.y + padTop + fontSize / doc.internal.scaleFactor

      doc.setFontSize(fontSize)
      const color = Array.isArray(cell.styles.textColor) ? cell.styles.textColor : defaultTextColor
      doc.setTextColor(...color)

      for (const line of lines) {
        let x = cell.x + padLeft
        const segments = String(line).split(DEVANAGARI_SEGMENT_RE).filter(Boolean)
        for (const seg of segments) {
          const isHindi = DEVANAGARI_RE.test(seg)
          doc.setFont(isHindi ? "NotoSansDevanagari" : "helvetica", "normal")
          doc.text(seg, x, y)
          x += doc.getTextWidth(seg)
        }
        y += lineHeight
      }
      doc.setFont("helvetica", "normal")
    },
  }
}
