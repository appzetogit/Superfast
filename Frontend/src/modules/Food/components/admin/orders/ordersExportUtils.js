const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}
import { getOrderTimerLabels } from "./OrderElapsedTimer"
import { registerDevanagariFont, getMixedScriptAutoTableHooks } from "../pdfMixedScript"

const resolveOrderAmount = (order) => {
  const raw = order?.totalAmount ?? order?.total ?? order?.pricing?.total ?? 0
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0
  const cleaned = String(raw || "").replace(/[^0-9.-]/g, "")
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : 0
}

const resolvePaymentType = (order) => {
  const paymentMethod = String(order?.payment?.method || order?.paymentMethod || "").toLowerCase()
  if (paymentMethod === "wallet") return "Wallet"
  if (order?.paymentType) return order.paymentType
  if (paymentMethod === "cash" || paymentMethod === "cod") return "Cash on Delivery"
  if (paymentMethod) return "Online"
  return "N/A"
}

const formatFoodItems = (order, separator = "\n") => {
  const items = Array.isArray(order?.items) ? order.items : []
  if (items.length === 0) return "No items"
  return items
    .map((item) => {
      const qty = item?.quantity || 1
      const name = item?.name || item?.itemName || item?.foodName || item?.title || "Unknown Item"
      const price = item?.price !== undefined && item?.price !== null && item?.price !== ""
        ? ` (Rs. ${Number(item.price).toFixed(2)})`
        : ""
      return `${qty}x ${name}${price}`
    })
    .join(separator)
}

const formatCancellationNote = (order) => {
  if (!order?.cancellationReason) return ""
  const prefix =
    order.cancelledBy === "user"
      ? "Cancelled by User - "
      : order.cancelledBy === "restaurant"
        ? "Cancelled by Restaurant - "
        : "Reason: "
  return `${prefix}${order.cancellationReason}`
}

const formatDateTimeStr = (order) => {
  const dateStr = order?.date || ""
  const timeStr = order?.time || ""
  if (dateStr && timeStr) return `${dateStr}, ${timeStr}`
  return dateStr || timeStr || "N/A"
}

const buildSpreadsheetStandardData = (orders, separator = "\n") => {
  const nowMs = Date.now()
  const headers = [
    "SI",
    "Order ID",
    "Order Date",
    "Order Time",
    "Total Time",
    "Delivery Time",
    "Order Type",
    "Order OTP",
    "Customer Name",
    "Customer Phone",
    "Restaurant",
    "Food Items",
    "Total Amount",
    "Payment Type",
    "Payment Status",
    "Collection Status",
    "Order Status",
    "Delivery Type",
    "Cancellation Reason"
  ]
  const rows = orders.map((order, index) => {
    const { totalText, deliveryText } = getOrderTimerLabels(order, nowMs)
    const amount = resolveOrderAmount(order)
    return [
      index + 1,
      order.orderId || order.id || "N/A",
      order.date || "N/A",
      order.time || "N/A",
      totalText || "--",
      deliveryText || "--",
      order.orderType || "Food",
      order.orderOtp || "--",
      order.customerName || "N/A",
      order.customerPhone || "N/A",
      order.restaurant || "N/A",
      formatFoodItems(order, separator),
      `Rs. ${amount.toFixed(2)}`,
      resolvePaymentType(order),
      order.paymentStatus || "Pending",
      order.paymentCollectionStatus || "",
      order.orderStatus || "N/A",
      order.deliveryType || "Home Delivery",
      formatCancellationNote(order)
    ]
  })
  return { headers, rows }
}

const buildPdfStandardData = (orders) => {
  const nowMs = Date.now()
  const headers = [[
    "SI",
    "Order ID",
    "Order Date",
    "Order Type",
    "Order OTP",
    "Customer Info",
    "Restaurant",
    "Food Items",
    "Total Amount",
    "Payment Type",
    "Payment Status",
    "Order Status"
  ]]
  const tableData = orders.map((order, index) => {
    const { totalText, deliveryText } = getOrderTimerLabels(order, nowMs)
    const timingParts = [
      totalText ? `Total: ${totalText}` : "",
      deliveryText ? `Del: ${deliveryText}` : ""
    ].filter(Boolean)
    const dateCell = [formatDateTimeStr(order), timingParts.join(" | ")].filter(Boolean).join("\n")

    const customerCell = [order.customerName || "N/A", order.customerPhone || ""].filter(Boolean).join("\n")
    const paymentStatusCell = [order.paymentStatus || "Pending", order.paymentCollectionStatus || ""]
      .filter(Boolean)
      .join("\n")
    const statusLine = [order.orderStatus || "N/A", order.deliveryType ? `(${order.deliveryType})` : ""]
      .filter(Boolean)
      .join(" ")
    const cancelNote = formatCancellationNote(order)
    const orderStatusCell = [statusLine, cancelNote].filter(Boolean).join("\n")
    const amount = resolveOrderAmount(order)

    return [
      index + 1,
      order.orderId || order.id || "N/A",
      dateCell,
      order.orderType || "Food",
      order.orderOtp || "--",
      customerCell,
      order.restaurant || "N/A",
      formatFoodItems(order, "\n"),
      `Rs. ${amount.toFixed(2)}`,
      resolvePaymentType(order),
      paymentStatusCell,
      orderStatusCell
    ]
  })
  return { headers, tableData }
}

// Export utility functions for orders
export const exportToCSV = (orders, filename = "orders") => {
  if (!orders || orders.length === 0) {
    alert("No data to export")
    return
  }

  // Detect order structure
  const firstOrder = orders[0]
  const isSubscription = firstOrder?.subscriptionId
  
  let headers, rows
  
  if (isSubscription) {
    headers = ["SI", "Subscription ID", "Order Type", "Duration", "Restaurant", "Customer Name", "Customer Phone", "Status", "Total Orders", "Delivered"]
    rows = orders.map((order, index) => [
      index + 1,
      order.subscriptionId,
      order.orderType,
      order.duration,
      order.restaurant,
      order.customerName,
      order.customerPhone,
      order.status,
      order.totalOrders,
      order.delivered
    ])
  } else {
    ({ headers, rows } = buildSpreadsheetStandardData(orders, "; "))
  }
  
  const csvContent = [
    headers.join(","),
    ...rows.map(row => row.map(cell => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
  ].join("\n")
  
  const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" })
  const link = document.createElement("a")
  const url = URL.createObjectURL(blob)
  link.setAttribute("href", url)
  link.setAttribute("download", `${filename}_${new Date().toISOString().split("T")[0]}.csv`)
  link.style.visibility = "hidden"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

export const exportToExcel = (orders, filename = "orders") => {
  if (!orders || orders.length === 0) {
    alert("No data to export")
    return
  }

  // Detect order structure
  const firstOrder = orders[0]
  const isSubscription = firstOrder?.subscriptionId
  const isOrderDetectDelivery = firstOrder?.userName && firstOrder?.orderDate // OrderDetectDelivery format
  
  let headers, rows
  
  if (isSubscription) {
    headers = ["SI", "Subscription ID", "Order Type", "Duration", "Restaurant", "Customer Name", "Customer Phone", "Status", "Total Orders", "Delivered"]
    rows = orders.map((order, index) => [
      index + 1,
      order.subscriptionId,
      order.orderType,
      order.duration,
      order.restaurant,
      order.customerName,
      order.customerPhone,
      order.status,
      order.totalOrders,
      order.delivered
    ])
  } else if (isOrderDetectDelivery) {
    // OrderDetectDelivery format - includes delivery boy info and payment details
    headers = ["SI", "Order ID", "Order Date", "Order Time", "Customer Name", "Customer Phone", "Restaurant Name", "Delivery Boy Name", "Delivery Boy Phone", "Status", "Total Amount", "Payment Status"]
    rows = orders.map((order, index) => {
      const originalOrder = order.originalOrder || {}
      const totalAmount = originalOrder.pricing?.total || originalOrder.totalAmount || originalOrder.total || 0
      const paymentStatus = originalOrder.payment?.status || originalOrder.paymentStatus || 'N/A'
      
      return [
        order.sl || index + 1,
        order.orderId || 'N/A',
        order.orderDate || 'N/A',
        order.orderTime || 'N/A',
        order.userName || 'N/A',
        order.userNumber || 'N/A',
        order.restaurantName || 'N/A',
        order.deliveryBoyName || 'N/A',
        order.deliveryBoyNumber || 'N/A',
        order.status || 'N/A',
        totalAmount > 0 ? `Rs. ${totalAmount.toFixed(2)}` : 'N/A',
        paymentStatus
      ]
    })
  } else {
    ({ headers, rows } = buildSpreadsheetStandardData(orders, "\n"))
  }
  
  // Helper function to escape HTML and preserve line breaks for multi-item cells
  const escapeHtml = (value) => {
    if (value === null || value === undefined) return ''
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/\n/g, '<br/>')
  }
  
  // Create HTML table for better Excel compatibility with UTF-8 encoding
  const htmlContent = `
    <html>
      <head>
        <meta charset="utf-8">
        <style>
          table { 
            border-collapse: collapse; 
            width: 100%; 
            font-family: Arial, sans-serif;
          }
          th, td { 
            border: 1px solid #ddd; 
            padding: 8px; 
            text-align: left; 
            vertical-align: top;
          }
          th { 
            background-color: #3b82f6; 
            color: white; 
            font-weight: bold; 
            text-align: center;
          }
          td { 
            white-space: normal; 
          }
          tr:nth-child(even) {
            background-color: #f9fafb;
          }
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
            ${rows.map(row => `
              <tr>
                ${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </body>
    </html>
  `
  
  const blob = new Blob([htmlContent], { type: "application/vnd.ms-excel;charset=utf-8" })
  const link = document.createElement("a")
  const url = URL.createObjectURL(blob)
  link.setAttribute("href", url)
  link.setAttribute("download", `${filename}_${new Date().toISOString().split("T")[0]}.xls`)
  link.style.visibility = "hidden"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export const exportToPDF = async (orders, filename = "orders") => {
  if (!orders || orders.length === 0) {
    alert("No data to export")
    return
  }

  try {
    // Dynamic import of jsPDF and autoTable for instant download
    const { default: jsPDF } = await import('jspdf')
    const { default: autoTable } = await import('jspdf-autotable')
    
    // Detect order structure
    const firstOrder = orders[0]
    const isSubscription = firstOrder?.subscriptionId
    const isOrderDetectDelivery = firstOrder?.userName && firstOrder?.orderDate // OrderDetectDelivery format
    
    const doc = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4'
    })
    
    registerDevanagariFont(doc)

    // Add title
    doc.setFontSize(16)
    doc.setFont("helvetica", "bold")
    doc.setTextColor(30, 30, 30)
    const title = filename.charAt(0).toUpperCase() + filename.slice(1).replace(/_/g, ' ')
    doc.text(title, 148, 15, { align: 'center' })
    
    // Add export info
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
    doc.text(`Exported on: ${exportDate} | Total Records: ${orders.length}`, 148, 22, { align: 'center' })
    
    let headers, tableData
    let isStandardOrderList = false
    
    if (isSubscription) {
      headers = [["SI", "Subscription ID", "Order Type", "Duration", "Restaurant", "Customer Name", "Customer Phone", "Status", "Total Orders", "Delivered"]]
      tableData = orders.map((order, index) => [
        index + 1,
        order.subscriptionId || 'N/A',
        order.orderType || 'N/A',
        order.duration || 'N/A',
        order.restaurant || 'N/A',
        order.customerName || 'N/A',
        order.customerPhone || 'N/A',
        order.status || 'N/A',
        order.totalOrders || 0,
        order.delivered || 'N/A'
      ])
    } else if (isOrderDetectDelivery) {
      // OrderDetectDelivery format - includes delivery boy info and payment details
      headers = [["SI", "Order ID", "Order Date", "Order Time", "Customer Name", "Customer Phone", "Restaurant Name", "Delivery Boy Name", "Delivery Boy Phone", "Status", "Total Amount", "Payment Status"]]
      tableData = orders.map((order, index) => {
        const originalOrder = order.originalOrder || {}
        const totalAmount = originalOrder.pricing?.total || originalOrder.totalAmount || originalOrder.total || 0
        const paymentStatus = originalOrder.payment?.status || originalOrder.paymentStatus || 'N/A'
        
        return [
          order.sl || index + 1,
          order.orderId || 'N/A',
          order.orderDate || 'N/A',
          order.orderTime || 'N/A',
          order.userName || 'N/A',
          order.userNumber || 'N/A',
          order.restaurantName || 'N/A',
          order.deliveryBoyName || 'N/A',
          order.deliveryBoyNumber || 'N/A',
          order.status || 'N/A',
          totalAmount > 0 ? `Rs. ${totalAmount.toFixed(2)}` : 'N/A',
          paymentStatus
        ]
      })
    } else {
      isStandardOrderList = true
      ;({ headers, tableData } = buildPdfStandardData(orders))
    }

    const columnStyles = isStandardOrderList
      ? {
          0: { cellWidth: 9 },   // SI
          1: { cellWidth: 21 },  // Order ID
          2: { cellWidth: 29 },  // Order Date + Timers
          3: { cellWidth: 13 },  // Order Type
          4: { cellWidth: 12 },  // Order OTP
          5: { cellWidth: 28 },  // Customer Info
          6: { cellWidth: 29 },  // Restaurant
          7: { cellWidth: 52 },  // Food Items
          8: { cellWidth: 20, halign: 'right' }, // Total Amount
          9: { cellWidth: 20 },  // Payment Type
          10: { cellWidth: 20 }, // Payment Status
          11: { cellWidth: 28 }, // Order Status
        }
      : {
          0: { cellWidth: 12 }, // SI
        }

    // Add table using autoTable
    autoTable(doc, {
      head: headers,
      body: tableData,
      startY: 28,
      styles: {
        fontSize: isStandardOrderList ? 6.5 : 7,
        cellPadding: isStandardOrderList ? 1.5 : 2,
        font: "helvetica",
        overflow: "linebreak",
        valign: "top"
      },
      headStyles: {
        fillColor: [59, 130, 246],
        textColor: 255,
        fontStyle: 'bold',
        fontSize: isStandardOrderList ? 7 : 8,
        font: "helvetica"
      },
      bodyStyles: {
        fontSize: isStandardOrderList ? 6.5 : 7,
        textColor: [30, 30, 30],
        font: "helvetica"
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252]
      },
      columnStyles,
      margin: isStandardOrderList
        ? { top: 28, left: 8, right: 8 }
        : { top: 28, left: 10, right: 10 },
      ...getMixedScriptAutoTableHooks(isStandardOrderList ? 6.5 : 7),
    })

    // Save the PDF instantly
    const fileTimestamp = new Date().toISOString().split("T")[0]
    doc.save(`${filename}_${fileTimestamp}.pdf`)
  } catch (error) {
    debugError("Error loading PDF library:", error)
    alert("Failed to load PDF library. Please try again.")
  }
}

export const exportToJSON = (orders, filename = "orders") => {
  const jsonContent = JSON.stringify(orders, null, 2)
  const blob = new Blob([jsonContent], { type: "application/json" })
  const link = document.createElement("a")
  const url = URL.createObjectURL(blob)
  link.setAttribute("href", url)
  link.setAttribute("download", `${filename}_${new Date().toISOString().split("T")[0]}.json`)
  link.style.visibility = "hidden"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}


