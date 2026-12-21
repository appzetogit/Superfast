const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}
import { registerDevanagariFont, getMixedScriptAutoTableHooks } from "../pdfMixedScript"

const formatJoiningDate = (value) => {
  if (!value) return "N/A"
  try {
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return String(value)
    const day = String(d.getDate()).padStart(2, "0")
    const month = d.toLocaleString("en-GB", { month: "short" })
    const year = d.getFullYear()
    const time = d.toLocaleString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    })
    return `${day} ${month} ${year}, ${time}`
  } catch {
    return String(value)
  }
}

const formatCustomerAmount = (value) => {
  const num = Number(value)
  const safe = Number.isFinite(num) ? num : 0
  return `Rs. ${safe.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const buildCustomerExportRows = (customers) => {
  const headers = ["SI", "Name", "Email", "Phone", "Total Orders", "Total Order Amount", "Joining Date", "Status"]
  const rows = customers.map((customer, index) => {
    const isActive = (customer.status ?? customer.isActive) !== false
    const totalOrders = Number(customer.totalOrder ?? customer.totalOrders ?? 0) || 0
    const totalAmount = Number(customer.totalOrderAmount ?? customer.totalSpent ?? 0) || 0
    return [
      customer.sl || index + 1,
      customer.name || "N/A",
      customer.email || "N/A",
      customer.phone || "N/A",
      totalOrders,
      formatCustomerAmount(totalAmount),
      formatJoiningDate(customer.joiningDate || customer.createdAt),
      isActive ? "Active" : "Inactive",
    ]
  })
  return { headers, rows }
}

// Export utility functions for customers
export const exportCustomersToCSV = (customers, filename = "customers") => {
  if (!customers || customers.length === 0) {
    alert("No customers to export")
    return
  }

  const { headers, rows } = buildCustomerExportRows(customers)
  
  // Escape commas and quotes in CSV
  const escapeCSV = (value) => {
    if (value === null || value === undefined) return ""
    const stringValue = String(value)
    if (stringValue.includes(",") || stringValue.includes('"') || stringValue.includes("\n")) {
      return `"${stringValue.replace(/"/g, '""')}"`
    }
    return stringValue
  }
  
  const csvContent = [
    headers.map(escapeCSV).join(","),
    ...rows.map(row => row.map(escapeCSV).join(","))
  ].join("\n")
  
  // Add BOM for Excel compatibility
  const BOM = "\uFEFF"
  const blob = new Blob([BOM + csvContent], { type: "text/csv;charset=utf-8;" })
  const link = document.createElement("a")
  const url = URL.createObjectURL(blob)
  link.setAttribute("href", url)
  const timestamp = new Date().toISOString().split("T")[0]
  link.setAttribute("download", `${filename}_${timestamp}.csv`)
  link.style.visibility = "hidden"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export const exportCustomersToExcel = (customers, filename = "customers") => {
  if (!customers || customers.length === 0) {
    alert("No customers to export")
    return
  }

  const { headers, rows } = buildCustomerExportRows(customers)

  const escapeHtml = (value) => {
    if (value === null || value === undefined) return ""
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
  }
  
  // Create HTML table for better Excel compatibility
  const htmlContent = `
    <html>
      <head>
        <meta charset="utf-8">
        <style>
          table { border-collapse: collapse; width: 100%; font-family: Arial, sans-serif; }
          th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
          th { background-color: #3b82f6; color: white; font-weight: bold; text-align: center; }
          tr:nth-child(even) { background-color: #f9fafb; }
        </style>
      </head>
      <body>
        <table>
          <thead>
            <tr>
              ${headers.map(h => `<th>${escapeHtml(h)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${rows.map(row => `<tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}
          </tbody>
        </table>
      </body>
    </html>
  `
  
  const blob = new Blob([htmlContent], { type: "application/vnd.ms-excel;charset=utf-8" })
  const link = document.createElement("a")
  const url = URL.createObjectURL(blob)
  link.setAttribute("href", url)
  const timestamp = new Date().toISOString().split("T")[0]
  link.setAttribute("download", `${filename}_${timestamp}.xls`)
  link.style.visibility = "hidden"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export const exportCustomersToPDF = async (customers, filename = "customers") => {
  if (!customers || customers.length === 0) {
    alert("No customers to export")
    return
  }

  try {
    const { default: jsPDF } = await import('jspdf')
    const { default: autoTable } = await import('jspdf-autotable')

    const doc = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4'
    })

    registerDevanagariFont(doc)

    // Centered title & metadata matching Orders PDF export
    doc.setFontSize(16)
    doc.setFont("helvetica", "bold")
    doc.setTextColor(30, 30, 30)
    const title = filename.charAt(0).toUpperCase() + filename.slice(1).replace(/_/g, ' ') + ' List'
    doc.text(title, 148.5, 15, { align: 'center' })

    doc.setFontSize(10)
    doc.setFont("helvetica", "normal")
    doc.setTextColor(100, 100, 100)
    const exportDate = new Date().toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
    doc.text(`Exported on: ${exportDate} | Total Records: ${customers.length}`, 148.5, 22, { align: 'center' })

    const { headers, rows } = buildCustomerExportRows(customers)
    const mixedHooks = getMixedScriptAutoTableHooks(7.5)

    autoTable(doc, {
      head: [headers],
      body: rows,
      startY: 28,
      styles: {
        fontSize: 7.5,
        cellPadding: 2,
        font: "helvetica",
        overflow: "linebreak",
        valign: "top"
      },
      headStyles: {
        fillColor: [59, 130, 246],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: 8,
        font: "helvetica"
      },
      bodyStyles: {
        fontSize: 7.5,
        textColor: [30, 30, 30],
        font: "helvetica"
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252]
      },
      columnStyles: {
        0: { cellWidth: 12 }, // SI
        1: { cellWidth: 45 }, // Name
        2: { cellWidth: 58 }, // Email
        3: { cellWidth: 32 }, // Phone
        4: { cellWidth: 22, halign: 'center' }, // Total Orders
        5: { cellWidth: 36, halign: 'right' },  // Total Order Amount
        6: { cellWidth: 46 }, // Joining Date
        7: { cellWidth: 30, halign: 'center' }, // Status
      },
      margin: { top: 28, left: 8, right: 8 },
      didParseCell: (data) => {
        mixedHooks.didParseCell(data)
        if (data.section === 'body' && data.column.index === 7) {
          const isActive = String(data.cell.raw || '').toLowerCase() === 'active'
          data.cell.styles.fontStyle = 'bold'
          data.cell.styles.textColor = isActive ? [5, 150, 105] : [225, 29, 72]
        }
      },
      willDrawCell: mixedHooks.willDrawCell,
      didDrawCell: mixedHooks.didDrawCell,
    })

    const fileTimestamp = new Date().toISOString().split("T")[0]
    doc.save(`${filename}_${fileTimestamp}.pdf`)
  } catch (error) {
    debugError("PDF export error:", error)
    alert("Failed to export PDF. Please try again.")
  }
}

export const exportCustomersToJSON = (customers, filename = "customers") => {
  if (!customers || customers.length === 0) {
    alert("No customers to export")
    return
  }

  // Format customers data for JSON export
  const formattedData = {
    exportDate: new Date().toISOString(),
    totalRecords: customers.length,
    customers: customers.map(customer => ({
      id: customer.id || customer.sl,
      name: customer.name || "N/A",
      email: customer.email || "N/A",
      phone: customer.phone || "N/A",
      totalOrders: customer.totalOrder || 0,
      totalOrderAmount: customer.totalOrderAmount || 0,
      joiningDate: customer.joiningDate || "N/A",
      status: customer.status ? "Active" : "Inactive",
      isActive: customer.status
    }))
  }

  const jsonContent = JSON.stringify(formattedData, null, 2)
  const blob = new Blob([jsonContent], { type: "application/json;charset=utf-8" })
  const link = document.createElement("a")
  const url = URL.createObjectURL(blob)
  link.setAttribute("href", url)
  const timestamp = new Date().toISOString().split("T")[0]
  link.setAttribute("download", `${filename}_${timestamp}.json`)
  link.style.visibility = "hidden"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}


