import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { useSession } from "@/hooks/use-session";
import { playSuccessChime } from "@/lib/sound";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  LogOut,
  Wallet,
  Loader2,
  BadgeCheck,
  Banknote,
  Bluetooth,
  BluetoothConnected,
  QrCode,
  Download,
  Eye,
  EyeOff,
  Flag,
  Plus,
  Minus,
} from "lucide-react";

import { isBluetoothSupported, linkHardware, sendPaymentOk } from "@/lib/bluetooth";
import { cleanAccount, formatAccount } from "@/lib/bank";
import { STATUS_LABELS, isActiveStatus, isBlockedStatus } from "@/lib/categories";
import { ResubmitDocs, DRIVER_DOCS } from "@/components/ResubmitDocs";
import { useTarifas } from "@/lib/tarifas";
import QRCode from "qrcode";
import type { jsPDF as JsPDFDocument } from "jspdf";

export const Route = createFileRoute("/driver")({ ssr: false, component: DriverPage });

type Tx = {
  id: string;
  amount: number;
  category: string;
  verification_code: string;
  created_at: string;
  tickets: number;
  fare_breakdown?: FareBreakdownItem[] | null;
};

type FareBreakdownItem = {
  category: string;
  tickets: number;
  amount: number;
  kind: "titular" | "acompanante";
};

type DriverReportTx = Pick<
  Tx,
  "id" | "amount" | "category" | "verification_code" | "created_at" | "tickets"
> & { fare_breakdown: Json };

function getLocalDateInputValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseFareBreakdown(value: Json): FareBreakdownItem[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const { category, tickets, amount, kind } = item;
    if (typeof category !== "string" || (kind !== "titular" && kind !== "acompanante")) {
      return [];
    }
    return [
      {
        category,
        tickets: typeof tickets === "number" ? tickets : 1,
        amount: typeof amount === "number" ? amount : 0,
        kind,
      },
    ];
  });
}

async function loadDriverReportLogoDataUrl() {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("No se pudo cargar el logo de Pago Justo"));
    image.src = "/icons/pasaje_qr_512x512.png";
  });

  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No se pudo preparar el logo para el reporte");
  context.drawImage(image, 0, 0);
  return canvas.toDataURL("image/png");
}

async function addDriverReportPdfHeader(pdf: JsPDFDocument, title: string, metadata: string[]) {
  const logo = await loadDriverReportLogoDataUrl();
  const margins = 14;
  const pageWidth = pdf.internal.pageSize.getWidth();
  pdf.addImage(logo, "PNG", margins, 8, 14, 14);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(15);
  pdf.setTextColor(7, 71, 131);
  pdf.text("QR Pago Justo", margins + 19, 17);
  pdf.setFontSize(12);
  pdf.setTextColor(17, 24, 39);
  pdf.text(title, margins, 29);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(8);
  pdf.setTextColor(71, 85, 105);
  let y = 35;
  for (const line of metadata) {
    const wrapped = pdf.splitTextToSize(line, pageWidth - margins * 2);
    pdf.text(wrapped, margins, y);
    y += wrapped.length * 4;
  }
  pdf.setTextColor(17, 24, 39);
  return y + 2;
}

type DriverPdfColumn = { title: string; width: number };

function drawDriverReportPdfTable(
  pdf: JsPDFDocument,
  columns: DriverPdfColumn[],
  rows: string[][],
  startY: number,
) {
  const margins = 14;
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const tableWidth = pageWidth - margins * 2;
  const totalWeight = columns.reduce((total, column) => total + column.width, 0);
  const columnWidths = columns.map((column) => (tableWidth * column.width) / totalWeight);
  let y = startY;

  const drawRow = (values: string[], header: boolean) => {
    pdf.setFont("helvetica", header ? "bold" : "normal");
    pdf.setFontSize(header ? 7 : 6.5);
    const lines = values.map((value, index) =>
      pdf.splitTextToSize(value || "—", columnWidths[index] - 4),
    );
    const rowHeight = Math.max(
      7,
      Math.max(...lines.map((cellLines) => cellLines.length)) * 3.5 + 4,
    );
    if (!header && y + rowHeight > pageHeight - margins) {
      pdf.addPage();
      y = 16;
      drawRow(
        columns.map((column) => column.title),
        true,
      );
    }

    let x = margins;
    for (let index = 0; index < columns.length; index += 1) {
      pdf.setDrawColor(148, 163, 184);
      pdf.setLineWidth(0.15);
      if (header) pdf.setFillColor(232, 240, 250);
      pdf.rect(x, y, columnWidths[index], rowHeight, header ? "FD" : "S");
      pdf.setTextColor(17, 24, 39);
      pdf.text(lines[index], x + 2, y + 4.5);
      x += columnWidths[index];
    }
    y += rowHeight;
  };

  drawRow(
    columns.map((column) => column.title),
    true,
  );
  rows.forEach((row) => drawRow(row, false));
}

function FareBreakdown({
  transaction,
  nombre,
}: {
  transaction: Tx;
  nombre: (category: string) => string;
}) {
  const items = Array.isArray(transaction.fare_breakdown) ? transaction.fare_breakdown : [];
  const holder = items.find((item) => item.kind === "titular");
  const companions = items.filter((item) => item.kind === "acompanante");

  return (
    <div className="mt-4 w-full max-w-sm rounded-lg border border-border bg-background p-3 text-left text-foreground">
      <div className="space-y-2">
        {holder || companions.length > 0 ? (
          <>
            {holder && (
              <div className="flex items-start justify-between gap-3 text-sm">
                <span>Titular {nombre(holder.category)}</span>
                <span className="shrink-0 font-medium tabular-nums">
                  Bs {Number(holder.amount).toFixed(2)}
                </span>
              </div>
            )}
            {companions.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-semibold">Acompañantes:</p>
                {companions.map((item, index) => (
                  <div
                    key={`${item.category}-${index}`}
                    className="flex items-start justify-between gap-3 text-sm"
                  >
                    <span>
                      {item.tickets > 1 ? `${item.tickets} ` : ""}
                      {nombre(item.category)}
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">
                      Bs {Number(item.amount).toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            Detalle por tipo no disponible para este pago.
          </p>
        )}
      </div>
      <div className="mt-2 flex justify-between gap-3 border-t pt-2 font-bold">
        <span>Total pagado</span>
        <span className="shrink-0 tabular-nums">Bs {Number(transaction.amount).toFixed(2)}</span>
      </div>
    </div>
  );
}

function DriverPage() {
  const { profile, userId, loading, refresh } = useSession();
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const { nombre } = useTarifas();
  const navigate = useNavigate();
  const [txs, setTxs] = useState<Tx[]>([]);
  const [lastPayment, setLastPayment] = useState<Tx | null>(null);
  const [flash, setFlash] = useState(false);
  const [codeQr, setCodeQr] = useState<string | null>(null);
  const [expandedTransactionId, setExpandedTransactionId] = useState<string | null>(null);

  // Withdraw modal
  const [wOpen, setWOpen] = useState(false);
  const [wAmount, setWAmount] = useState("");
  const [wBusy, setWBusy] = useState(false);
  const [withdrawalPending, setWithdrawalPending] = useState(false);
  const [withdrawalStatusLoading, setWithdrawalStatusLoading] = useState(true);

  // Bluetooth hardware link
  const [btName, setBtName] = useState<string | null>(null);
  const [btBusy, setBtBusy] = useState(false);
  const [btOpen, setBtOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [hideMoney, setHideMoney] = useState(true);
  const [glow, setGlow] = useState(false);
  const [showCount, setShowCount] = useState<string>("5");
  const [reportOpen, setReportOpen] = useState(false);
  const [reportStartDate, setReportStartDate] = useState(() => getLocalDateInputValue());
  const [reportEndDate, setReportEndDate] = useState(() => getLocalDateInputValue());
  const [reportBusy, setReportBusy] = useState<"excel" | "pdf" | null>(null);

  async function loadReportTransactions(): Promise<DriverReportTx[]> {
    if (!userId || profile?.role !== "driver") {
      throw new Error("No se pudo verificar la cuenta del chofer");
    }
    if (!reportStartDate || !reportEndDate || reportStartDate > reportEndDate) {
      throw new Error("Selecciona un rango de fechas válido");
    }

    const start = new Date(`${reportStartDate}T00:00:00`);
    const exclusiveEnd = new Date(`${reportEndDate}T00:00:00`);
    exclusiveEnd.setDate(exclusiveEnd.getDate() + 1);
    const transactions: DriverReportTx[] = [];
    const pageSize = 1000;
    let offset = 0;

    while (true) {
      const { data, error } = await supabase
        .from("transactions")
        .select("id, amount, category, verification_code, created_at, tickets, fare_breakdown")
        .eq("driver_id", userId)
        .gte("created_at", start.toISOString())
        .lt("created_at", exclusiveEnd.toISOString())
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + pageSize - 1);
      if (error) throw new Error(`No se pudieron cargar los pagos: ${error.message}`);

      const page = (data ?? []) as DriverReportTx[];
      transactions.push(...page);
      if (page.length < pageSize) return transactions;
      offset += pageSize;
    }
  }

  async function handleReportExport(format: "excel" | "pdf") {
    setReportBusy(format);
    try {
      const transactions = await loadReportTransactions();
      if (transactions.length === 0) {
        toast.info("No hay pagos cancelados en el rango seleccionado");
        return;
      }

      const driverName =
        [profile?.first_name, profile?.paternal_surname, profile?.maternal_surname]
          .filter(Boolean)
          .join(" ") || "Chofer";
      const driverDetails = [
        `Chofer: ${driverName}`,
        `Código: ${profile?.driver_code || "No disponible"} · Línea/unidad: ${
          profile?.transport_line || "No disponible"
        }`,
      ];
      const period =
        `${new Date(`${reportStartDate}T00:00:00`).toLocaleDateString("es-BO")} - ` +
        new Date(`${reportEndDate}T00:00:00`).toLocaleDateString("es-BO");
      const generatedAt = new Date().toLocaleString("es-BO");
      const passengerTotal = transactions.reduce(
        (total, transaction) => total + Number(transaction.tickets ?? 1),
        0,
      );
      const amountTotal = transactions.reduce(
        (total, transaction) => total + Number(transaction.amount ?? 0),
        0,
      );
      const summary = [
        { label: "Transacciones canceladas", value: String(transactions.length) },
        { label: "Total de pasajeros", value: String(passengerTotal) },
        { label: "Monto cancelado", value: `Bs ${amountTotal.toFixed(2)}` },
      ];

      if (format === "pdf") {
        const { jsPDF } = await import("jspdf");
        const pdf = new jsPDF({ orientation: "landscape" });
        const metadata = [
          ...driverDetails,
          `Periodo consultado: ${period}`,
          `Generado: ${generatedAt}`,
        ];
        let y = await addDriverReportPdfHeader(pdf, "Reporte de pagos cancelados", metadata);
        const pageWidth = pdf.internal.pageSize.getWidth();
        const margin = 14;
        const summaryWidth = (pageWidth - margin * 2) / summary.length;
        summary.forEach((item, index) => {
          const x = margin + index * summaryWidth;
          pdf.setDrawColor(148, 163, 184);
          pdf.setFillColor(245, 248, 252);
          pdf.rect(x, y, summaryWidth, 15, "FD");
          pdf.setFont("helvetica", "normal");
          pdf.setFontSize(8);
          pdf.text(item.label, x + 3, y + 5);
          pdf.setFont("helvetica", "bold");
          pdf.setFontSize(10);
          pdf.text(item.value, x + 3, y + 11);
        });
        y += 21;
        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(11);
        pdf.text("Detalle de pagos cancelados", margin, y);
        y += 3;
        drawDriverReportPdfTable(
          pdf,
          [
            { title: "Fecha y hora", width: 1.5 },
            { title: "Código de validación", width: 1.2 },
            { title: "Tipo de pasajero/tarifa principal", width: 1.5 },
            { title: "Acompañantes/tarifas extra", width: 2.5 },
            { title: "Cantidad de pasajeros", width: 1.1 },
            { title: "Monto cancelado (Bs)", width: 1.2 },
          ],
          transactions.map((transaction) => {
            const fareItems = parseFareBreakdown(transaction.fare_breakdown);
            const holder = fareItems.find((item) => item.kind === "titular");
            const companions = fareItems
              .filter((item) => item.kind === "acompanante")
              .map(
                (item) => `${item.tickets > 1 ? `${item.tickets} × ` : ""}${nombre(item.category)}`,
              )
              .join(", ");
            return [
              new Date(transaction.created_at).toLocaleString("es-BO"),
              transaction.verification_code,
              nombre(holder?.category ?? transaction.category),
              companions || "—",
              String(transaction.tickets ?? 1),
              Number(transaction.amount).toFixed(2),
            ];
          }),
          y,
        );
        pdf.save(`pagos-cancelados-${reportStartDate}-${reportEndDate}.pdf`);
      } else {
        const { default: ExcelJS } = await import("exceljs");
        const workbook = new ExcelJS.Workbook();
        const logo = await loadDriverReportLogoDataUrl();
        const logoId = workbook.addImage({ base64: logo, extension: "png" });
        const worksheet = workbook.addWorksheet("Pagos cancelados");
        worksheet.columns = [
          { width: 24 },
          { width: 22 },
          { width: 28 },
          { width: 38 },
          { width: 20 },
          { width: 22 },
        ];
        worksheet.mergeCells("A1:B4");
        worksheet.mergeCells("C1:F1");
        worksheet.mergeCells("C2:F2");
        worksheet.mergeCells("C3:F3");
        worksheet.mergeCells("C4:F4");
        worksheet.mergeCells("C5:F5");
        worksheet.mergeCells("C6:F6");
        worksheet.addImage(logoId, {
          tl: { col: 0.12, row: 0.12 },
          ext: { width: 58, height: 58 },
        });
        worksheet.getCell("C1").value = "QR Pago Justo";
        worksheet.getCell("C1").font = {
          name: "Arial",
          size: 20,
          bold: true,
          color: { argb: "FF0758A5" },
        };
        worksheet.getCell("C2").value = "Reporte de pagos cancelados";
        worksheet.getCell("C2").font = {
          name: "Arial",
          size: 15,
          bold: true,
          color: { argb: "FF111827" },
        };
        worksheet.getCell("C3").value = driverDetails[0];
        worksheet.getCell("C4").value = driverDetails[1];
        worksheet.getCell("C5").value = `Periodo consultado: ${period}`;
        worksheet.getCell("C6").value = `Generado: ${generatedAt}`;
        for (const cell of ["C1", "C2", "C3", "C4", "C5", "C6"]) {
          worksheet.getCell(cell).alignment = { vertical: "middle", wrapText: true };
        }
        for (let row = 1; row <= 6; row += 1) worksheet.getRow(row).height = row <= 2 ? 26 : 20;

        const border = {
          top: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
          bottom: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
          left: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
          right: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
        };
        const summaryLabels = [
          "Transacciones canceladas",
          "Total de pasajeros",
          "Monto cancelado (Bs)",
        ];
        const summaryValues = [transactions.length, passengerTotal, Number(amountTotal.toFixed(2))];
        for (let index = 0; index < summary.length; index += 1) {
          const firstColumn = index * 2 + 1;
          worksheet.mergeCells(8, firstColumn, 8, firstColumn + 1);
          worksheet.mergeCells(9, firstColumn, 9, firstColumn + 1);
          const labelCell = worksheet.getCell(8, firstColumn);
          labelCell.value = summaryLabels[index];
          labelCell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FF0758A5" } };
          labelCell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
          const valueCell = worksheet.getCell(9, firstColumn);
          valueCell.value = summaryValues[index];
          valueCell.font = { name: "Arial", size: 12, bold: true, color: { argb: "FF111827" } };
          valueCell.alignment = { horizontal: "center", vertical: "middle" };
          for (let row = 8; row <= 9; row += 1) {
            for (let column = firstColumn; column <= firstColumn + 1; column += 1) {
              worksheet.getCell(row, column).border = border;
            }
          }
        }

        worksheet.mergeCells("A11:F11");
        worksheet.getCell("A11").value = "Detalle de pagos cancelados";
        worksheet.getCell("A11").font = {
          name: "Arial",
          size: 12,
          bold: true,
          color: { argb: "FF111827" },
        };
        const headers = [
          "Fecha y hora",
          "Código de validación",
          "Tipo de pasajero/tarifa principal",
          "Acompañantes/tarifas extra",
          "Cantidad de pasajeros",
          "Monto cancelado (Bs)",
        ];
        const headerRow = worksheet.getRow(12);
        headers.forEach((header, index) => {
          const cell = headerRow.getCell(index + 1);
          cell.value = header;
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0758A5" } };
          cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
          cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
          cell.border = border;
        });
        headerRow.height = 32;

        for (const transaction of transactions) {
          const fareItems = parseFareBreakdown(transaction.fare_breakdown);
          const holder = fareItems.find((item) => item.kind === "titular");
          const companions = fareItems
            .filter((item) => item.kind === "acompanante")
            .map(
              (item) => `${item.tickets > 1 ? `${item.tickets} × ` : ""}${nombre(item.category)}`,
            )
            .join(", ");
          const row = worksheet.addRow([
            new Date(transaction.created_at).toLocaleString("es-BO"),
            transaction.verification_code,
            nombre(holder?.category ?? transaction.category),
            companions || "—",
            Number(transaction.tickets ?? 1),
            Number(transaction.amount),
          ]);
          row.height = 24;
          row.eachCell({ includeEmpty: true }, (cell) => {
            cell.font = { name: "Arial", size: 10, color: { argb: "FF111827" } };
            cell.alignment = { vertical: "middle", wrapText: true };
            cell.border = border;
          });
        }
        worksheet.autoFilter = {
          from: { row: 12, column: 1 },
          to: { row: Math.max(12, worksheet.rowCount), column: headers.length },
        };
        worksheet.views = [{ state: "frozen", ySplit: 12, showGridLines: false }];
        worksheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1 };
        workbook.creator = "QR Pago Justo";
        const output = await workbook.xlsx.writeBuffer();
        const file = new Blob([output], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
        const downloadUrl = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = downloadUrl;
        link.download = `pagos-cancelados-${reportStartDate}-${reportEndDate}.xlsx`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 0);
      }

      toast.success(`Reporte ${format === "pdf" ? "PDF" : "Excel"} generado`);
      setReportOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo generar el reporte");
    } finally {
      setReportBusy(null);
    }
  }

  async function downloadQr() {
    if (!codeQr) return;
    const code = profile?.driver_code ?? "";
    try {
      const [qrData] = await Promise.all([
        QRCode.toDataURL(code, { width: 512, margin: 2, errorCorrectionLevel: "H" }),
      ]);
      const loadImage = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error("No se pudo cargar la imagen para el QR"));
          image.src = src;
        });
      const [logo, qrImage] = await Promise.all([
        loadImage("/icons/pasaje_qr_512x512.png"),
        loadImage(qrData),
      ]);

      const W = 640;
      const H = 820;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No se pudo preparar la imagen para descargar");

      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(0, 0, W, H);
      ctx.drawImage(logo, 52, 30, 145, 145);

      ctx.fillStyle = "#7dd3fc";
      ctx.beginPath();
      ctx.roundRect(222, 42, 72, 48, 4);
      ctx.fill();
      ctx.fillStyle = "#1f4fa3";
      ctx.textAlign = "center";
      ctx.font = "bold 34px system-ui, sans-serif";
      ctx.fillText("QR", 258, 77);
      ctx.textAlign = "left";
      ctx.font = "bold 50px system-ui, sans-serif";
      ctx.fillText("Pago Justo", 220, 145, 390);
      ctx.fillStyle = "#475569";
      ctx.font = "18px system-ui, sans-serif";
      ctx.fillText("TRANSPORTE PÚBLICO CERCADO", 222, 174);

      ctx.fillStyle = "#1f4fa3";
      ctx.fillRect(55, 246, 530, 535);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(78, 273, 484, 481);
      ctx.fillStyle = "#1f4fa3";
      ctx.beginPath();
      ctx.roundRect(130, 212, 380, 72, 24);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.font = "bold 48px system-ui, sans-serif";
      ctx.fillText("ESCANÉAME", W / 2, 263);

      ctx.fillStyle = "#0b1b3a";
      ctx.font = "bold 64px system-ui, sans-serif";
      ctx.fillText(code, W / 2, 354);
      const size = 340;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(qrImage, (W - size) / 2, 370, size, size);
      ctx.fillStyle = "#1f2937";
      ctx.font = "20px system-ui, sans-serif";
      ctx.fillText("Escanea el QR o ingresa el código", W / 2, 743);

      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = `${code || "chofer"}-qr.png`;
      a.click();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo descargar el QR");
    }
  }

  async function linkBluetooth() {
    if (!isBluetoothSupported()) return toast.error("Este navegador no soporta Web Bluetooth");
    setBtBusy(true);
    try {
      const name = await linkHardware();
      setBtName(name);
      toast.success(`Hardware ${name} enlazado`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo enlazar el hardware");
    } finally {
      setBtBusy(false);
    }
  }

  useEffect(() => {
    if (loading) return;
    if (!profile || !userId) navigate({ to: "/" });
    else if (profile.role !== "driver") navigate({ to: "/" });
  }, [loading, profile, userId, navigate]);

  useEffect(() => {
    if (!profile?.driver_code) return;
    QRCode.toDataURL(profile.driver_code, { width: 320, margin: 1 })
      .then(setCodeQr)
      .catch(() => setCodeQr(null));
  }, [profile?.driver_code]);

  useEffect(() => {
    if (!userId || profile?.role !== "driver") return;
    let cancelled = false;

    async function loadWithdrawalStatus() {
      setWithdrawalStatusLoading(true);
      const { data, error } = await supabase.functions.invoke("bank-withdraw", {
        body: { action: "status" },
      });
      if (!cancelled) {
        if (!error) setWithdrawalPending(Boolean((data as { pending?: boolean })?.pending));
        setWithdrawalStatusLoading(false);
      }
    }

    void loadWithdrawalStatus();
    return () => {
      cancelled = true;
    };
  }, [userId, profile?.role]);

  useEffect(() => {
    if (!userId) return;
    const driverId = userId;
    let active = true;
    let flashTimeout: ReturnType<typeof setTimeout> | undefined;
    let glowTimeout: ReturnType<typeof setTimeout> | undefined;

    function mergeTransactions(current: Tx[], incoming: Tx[]) {
      const byId = new Map(current.map((transaction) => [transaction.id, transaction]));
      for (const transaction of incoming) byId.set(transaction.id, transaction);
      return Array.from(byId.values()).sort(
        (first, second) =>
          new Date(second.created_at).getTime() - new Date(first.created_at).getTime(),
      );
    }

    async function loadTodayTransactions() {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const { data, error } = await supabase
        .from("transactions")
        .select("*")
        .eq("driver_id", driverId)
        .gte("created_at", today.toISOString())
        .order("created_at", { ascending: false })
        .limit(500);
      if (!active) return;
      if (error) {
        toast.error(`No se pudieron cargar las validaciones: ${error.message}`);
        return;
      }
      setTxs((current) => mergeTransactions(current, (data as Tx[]) ?? []));
    }

    const ch = supabase
      .channel("driver-tx-" + driverId)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "transactions",
          filter: `driver_id=eq.${driverId}`,
        },
        (payload) => {
          const t = payload.new as Tx;
          setTxs((current) => mergeTransactions(current, [t]));
          setLastPayment(t);
          setFlash(true);
          setGlow(true);
          playSuccessChime();
          void sendPaymentOk(t).catch((error: unknown) => {
            toast.error(
              `Pago registrado, pero no se pudo enviar al tablero: ${
                error instanceof Error ? error.message : "error de Bluetooth"
              }`,
            );
          });
          void refreshRef.current();
          if (flashTimeout) clearTimeout(flashTimeout);
          if (glowTimeout) clearTimeout(glowTimeout);
          flashTimeout = setTimeout(() => setFlash(false), 5000);
          glowTimeout = setTimeout(() => setGlow(false), 10000);
        },
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") {
          void loadTodayTransactions();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          toast.error(
            `No se pudo mantener la actualización en tiempo real${error?.message ? `: ${error.message}` : "."}`,
          );
        }
      });
    return () => {
      active = false;
      if (flashTimeout) clearTimeout(flashTimeout);
      if (glowTimeout) clearTimeout(glowTimeout);
      supabase.removeChannel(ch);
    };
  }, [userId]);

  async function doWithdraw() {
    const amount = Number(wAmount);
    const balance = Number(profile?.balance ?? 0);
    const account = cleanAccount(profile?.bank_account ?? "");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000) {
      return toast.error("Ingresa un monto válido de hasta Bs 1.000");
    }
    if (amount > balance) return toast.error("Saldo insuficiente");
    if (!account) return toast.error("No tienes una cuenta bancaria registrada");
    if (withdrawalPending) return toast.error("Ya tienes un retiro en revisión");

    setWBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("bank-withdraw", {
        body: { amount },
      });

      if (error) {
        let message = error.message;
        let reconciliationRequired = false;
        const response = (error as { context?: Response }).context;
        if (response) {
          try {
            const body = (await response.json()) as {
              error?: string;
              reconciliationRequired?: boolean;
            };
            if (body.error) message = body.error;
            reconciliationRequired = Boolean(body.reconciliationRequired);
          } catch {
            // Conserva el mensaje original cuando la respuesta no sea JSON.
          }
        }
        if (reconciliationRequired) setWithdrawalPending(true);
        throw new Error(message);
      }

      const result = data as {
        ok?: boolean;
        walletBalance?: number;
        bankBalance?: number | null;
        error?: string;
      } | null;
      if (!result?.ok) throw new Error(result?.error || "No se pudo completar el retiro");

      await refresh();
      setWithdrawalPending(false);
      playSuccessChime();
      toast.success(
        `Retiro de Bs ${amount.toFixed(2)} enviado a ${formatAccount(profile?.bank_name, account)}`,
      );
      setWOpen(false);
      setWAmount("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Error al retirar");
    } finally {
      setWBusy(false);
    }
  }

  if (loading || !profile) return <div className="p-8">Cargando...</div>;

  if (!isActiveStatus(profile.status)) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <Card className="max-w-md w-full space-y-3 border-brand-blue/15 p-6">
          <h2 className="text-xl font-bold text-center">
            Cuenta: {STATUS_LABELS[String(profile.status).toLowerCase()] ?? profile.status}
          </h2>
          <p className="text-sm text-muted-foreground text-center">
            Tu cuenta de chofer debe ser aprobada por un supervisor antes de operar.
          </p>
          {profile.driver_code && (
            <p className="text-sm text-center">
              Tu código: <strong>{profile.driver_code}</strong>
            </p>
          )}
          {isBlockedStatus(profile.status) && (
            <ResubmitDocs profile={profile} docs={DRIVER_DOCS} onDone={refresh} />
          )}
          <Button
            variant="outline"
            className="w-full border-brand-blue text-brand-blue hover:bg-brand-blue-light"
            onClick={async () => {
              await supabase.auth.signOut();
              navigate({ to: "/" });
            }}
          >
            <LogOut className="w-4 h-4 mr-2" /> Cerrar sesión
          </Button>
        </Card>
      </div>
    );
  }

  const totalTickets = txs.reduce((s, t) => s + Number(t.tickets ?? 1), 0);
  const totalToday = txs.reduce((s, t) => s + Number(t.amount), 0);
  const balance = Number(profile.balance ?? 0);
  const account = cleanAccount(profile.bank_account ?? "");
  const money = (n: number) => (hideMoney ? "••••••" : `Bs ${n.toFixed(2)}`);

  return (
    <div className="relative mx-auto min-h-screen max-w-2xl space-y-4 bg-gradient-to-b from-brand-blue-light/40 via-background to-brand-orange-light/30 p-4">
      {/* Full-screen success overlay */}
      {flash && (
        <div className="fixed inset-0 z-50 flex min-h-full flex-col items-center justify-start overflow-y-auto bg-black p-6 py-8 text-center sm:justify-center">
          <BadgeCheck className="w-24 h-24 text-[#00FF66] mb-4" />
          <p className="text-4xl font-black text-[#00FF66] uppercase tracking-wide">
            ¡Pago Recibido!
          </p>
          <p className="text-3xl font-black text-white mt-2">
            {Number(lastPayment?.tickets ?? 1)} Pasaje
            {Number(lastPayment?.tickets ?? 1) > 1 ? "s" : ""}
          </p>
          <p className="text-white/70 mt-6 text-base uppercase tracking-[0.3em]">
            Código de validación
          </p>
          <p className="text-[5.5rem] leading-none font-black text-[#00FF66] tracking-widest tabular-nums drop-shadow-[0_0_25px_rgba(0,255,102,0.6)]">
            {lastPayment?.verification_code}
          </p>
          {lastPayment && <FareBreakdown transaction={lastPayment} nombre={nombre} />}
        </div>
      )}

      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-brand-blue/15 bg-background/90 py-2 backdrop-blur">
        <div className="min-w-0">
          <p className="text-xs uppercase text-muted-foreground">Chofer</p>
          <h1 className="font-bold truncate">
            {profile.first_name} {profile.paternal_surname}
          </h1>
        </div>
        <div className="flex items-center gap-1">
          {/* Bluetooth */}
          <Dialog open={btOpen} onOpenChange={setBtOpen}>
            <DialogTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="text-brand-blue hover:bg-brand-orange-light hover:text-brand-blue-dark"
                aria-label="Enlazar tablero de hardware"
                title={btName ? `Hardware enlazado: ${btName}` : "Enlazar hardware"}
              >
                {btName ? (
                  <BluetoothConnected className="w-5 h-5 text-success" />
                ) : (
                  <Bluetooth className="w-5 h-5" />
                )}
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-full sm:max-w-sm">
              <DialogHeader>
                <DialogTitle>Tablero de Hardware</DialogTitle>
              </DialogHeader>
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Estado:{" "}
                  <span className={btName ? "text-success font-medium" : "font-medium"}>
                    {btName ? `Conectado (${btName})` : "Desconectado"}
                  </span>
                </p>
                <Button
                  className="w-full bg-brand-orange text-brand-ink hover:bg-brand-orange-dark"
                  onClick={linkBluetooth}
                  disabled={btBusy}
                >
                  {btBusy ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Bluetooth className="w-4 h-4 mr-2" />
                  )}
                  {btName ? "Reconectar" : "Enlazar Tablero de Hardware"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>

          {/* Driver QR */}
          <Dialog open={qrOpen} onOpenChange={setQrOpen}>
            <DialogTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="text-brand-blue hover:bg-brand-orange-light hover:text-brand-blue-dark"
                aria-label="Ver mi código QR"
              >
                <QrCode className="w-5 h-5" />
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-full sm:max-w-sm">
              <DialogHeader>
                <DialogTitle>Mi código de chofer</DialogTitle>
              </DialogHeader>
              <div className="text-center space-y-3">
                <div className="text-5xl font-black tracking-widest text-brand-orange-dark">
                  {profile.driver_code}
                </div>
                {codeQr && (
                  <div className="inline-block rounded-lg border border-brand-blue/15 bg-white p-3">
                    <img
                      src={codeQr}
                      alt={`QR del chofer ${profile.driver_code}`}
                      className="w-56 h-56"
                    />
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  Los pasajeros escanean este QR (o tipean el código) para pagar
                </p>
                <Button
                  className="w-full bg-brand-blue text-white hover:bg-brand-blue-dark focus-visible:ring-brand-orange"
                  onClick={downloadQr}
                  disabled={!codeQr}
                >
                  <Download className="w-4 h-4 mr-2" /> Descargar QR
                </Button>
              </div>
            </DialogContent>
          </Dialog>

          {/* Retirar ganancias */}
          <Dialog open={wOpen} onOpenChange={setWOpen}>
            <DialogTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Retirar ganancias"
                title={
                  withdrawalPending
                    ? "Retiro en revisión"
                    : !account
                      ? "Registra una cuenta bancaria para retirar"
                      : balance <= 0
                        ? "No tienes saldo disponible"
                        : "Retirar ganancias"
                }
                disabled={balance <= 0 || !account || withdrawalPending || withdrawalStatusLoading}
              >
                <Banknote className="w-5 h-5" />
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-full sm:max-w-sm">
              <DialogHeader>
                <DialogTitle>Retirar ganancias</DialogTitle>
              </DialogHeader>
              <div className="space-y-3">
                <div>
                  <Label>Monto (Bs)</Label>
                  <Input
                    type="number"
                    min={1}
                    step="0.5"
                    value={wAmount}
                    onChange={(e) => setWAmount(e.target.value)}
                    placeholder={balance.toFixed(2)}
                  />
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="px-0 text-brand-blue hover:text-brand-orange-dark"
                    onClick={() => setWAmount(balance.toFixed(2))}
                  >
                    Retirar todo
                  </Button>
                </div>
                <div>
                  <Label>Cuenta bancaria registrada</Label>
                  {account ? (
                    <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                      {formatAccount(profile.bank_name, account)}
                    </p>
                  ) : (
                    <p className="text-sm text-destructive">
                      No tienes una cuenta bancaria registrada.
                    </p>
                  )}
                </div>
                <Button
                  className="w-full bg-brand-orange text-brand-ink hover:bg-brand-orange-dark"
                  onClick={doWithdraw}
                  disabled={
                    wBusy ||
                    !account ||
                    withdrawalPending ||
                    Number(wAmount) <= 0 ||
                    Number(wAmount) > Math.min(balance, 1000)
                  }
                >
                  {wBusy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />} Confirmar retiro
                </Button>
              </div>
            </DialogContent>
          </Dialog>

          <Button
            size="icon"
            variant="ghost"
            className="text-brand-blue hover:bg-brand-orange-light hover:text-brand-blue-dark"
            asChild
            aria-label="Reportes"
          >
            <Link to="/reportes">
              <Flag className="w-5 h-5" />
            </Link>
          </Button>

          <Button
            size="icon"
            variant="ghost"
            className="text-brand-blue hover:bg-brand-orange-light hover:text-brand-blue-dark"
            aria-label="Cerrar sesión"
            onClick={async () => {
              await supabase.auth.signOut();
              navigate({ to: "/" });
            }}
          >
            <LogOut className="w-5 h-5" />
          </Button>
        </div>
      </header>

      {withdrawalPending && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          Tu retiro está en revisión. El saldo permanece reservado y no debes repetir la operación.
        </div>
      )}

      {/* 1. Última validación destacada */}
      {txs[0] && (
        <div
          className={`rounded-2xl bg-emerald-500 text-white p-6 text-center shadow-lg ${glow ? "animate-pulse ring-8 ring-emerald-300/60" : ""}`}
        >
          <p className="text-xs uppercase tracking-[0.3em] text-white/80">Última validación</p>
          <div className="text-5xl font-black tracking-widest tabular-nums my-2">
            {txs[0].verification_code}
          </div>
          <p className="text-xl font-bold">
            {Number(txs[0].tickets ?? 1)} Pasaje{Number(txs[0].tickets ?? 1) > 1 ? "s" : ""} · Pago
            recibido
          </p>
          <FareBreakdown transaction={txs[0]} nombre={nombre} />
        </div>
      )}

      {/* 2. Validaciones recientes */}
      <Card className="border-brand-blue/15 p-4 shadow-md">
        <div className="mb-2 flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-center">
          <h3 className="font-semibold">Validaciones recientes</h3>
          <div className="flex flex-wrap items-center gap-1">
            {["3", "5", "10", "all"].map((v) => (
              <Button
                key={v}
                size="sm"
                variant={showCount === v ? "default" : "outline"}
                className={`h-7 px-2 text-xs ${
                  showCount === v
                    ? "bg-brand-orange text-brand-ink hover:bg-brand-orange-dark"
                    : "border-brand-blue/20 text-brand-blue hover:bg-brand-blue-light"
                }`}
                onClick={() => setShowCount(v)}
              >
                {v === "all" ? "Todas" : v}
              </Button>
            ))}
            <Dialog open={reportOpen} onOpenChange={setReportOpen}>
              <DialogTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 border-brand-blue/20 px-2 text-xs text-brand-blue hover:bg-brand-blue-light"
                >
                  <Download className="mr-1 h-3.5 w-3.5" />
                  Reporte
                </Button>
              </DialogTrigger>
              <DialogContent className="w-[calc(100%-2rem)] sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Reporte de pagos cancelados</DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm text-muted-foreground">
                      Selecciona el periodo para consultar tus pagos cancelados.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="shrink-0 text-brand-blue hover:bg-brand-blue-light"
                      onClick={() => {
                        const today = getLocalDateInputValue();
                        setReportStartDate(today);
                        setReportEndDate(today);
                      }}
                    >
                      Hoy
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-2">
                      <Label htmlFor="driver-report-start">Fecha inicio</Label>
                      <Input
                        id="driver-report-start"
                        type="date"
                        value={reportStartDate}
                        onChange={(event) => setReportStartDate(event.target.value)}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="driver-report-end">Fecha fin</Label>
                      <Input
                        id="driver-report-end"
                        type="date"
                        value={reportEndDate}
                        onChange={(event) => setReportEndDate(event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full border-brand-blue/25 text-brand-blue hover:bg-brand-blue-light"
                      onClick={() => void handleReportExport("excel")}
                      disabled={reportBusy !== null}
                    >
                      {reportBusy === "excel" ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="mr-2 h-4 w-4" />
                      )}
                      Exportar Excel
                    </Button>
                    <Button
                      type="button"
                      className="w-full bg-brand-blue text-white hover:bg-brand-blue-dark focus-visible:ring-brand-orange"
                      onClick={() => void handleReportExport("pdf")}
                      disabled={reportBusy !== null}
                    >
                      {reportBusy === "pdf" ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Download className="mr-2 h-4 w-4" />
                      )}
                      Generar reporte PDF
                    </Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </div>
        <div className="divide-y text-sm">
          {(showCount === "all" ? txs : txs.slice(0, Number(showCount))).map((t) => (
            <div key={t.id} className="py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-base font-bold">{t.verification_code}</span>
                <span>
                  {Number(t.tickets ?? 1)} pasaje{Number(t.tickets ?? 1) > 1 ? "s" : ""}
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(t.created_at).toLocaleTimeString()}
                </span>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-7 w-7 shrink-0 border-brand-blue/20 text-brand-blue hover:bg-brand-blue-light"
                  aria-label={
                    expandedTransactionId === t.id
                      ? `Ocultar desglose del pago ${t.verification_code}`
                      : `Ver desglose del pago ${t.verification_code}`
                  }
                  aria-expanded={expandedTransactionId === t.id}
                  onClick={() =>
                    setExpandedTransactionId((current) => (current === t.id ? null : t.id))
                  }
                >
                  {expandedTransactionId === t.id ? (
                    <Minus className="h-4 w-4" />
                  ) : (
                    <Plus className="h-4 w-4" />
                  )}
                </Button>
              </div>
              {expandedTransactionId === t.id && (
                <div className="pl-1">
                  <FareBreakdown transaction={t} nombre={nombre} />
                </div>
              )}
            </div>
          ))}
          {txs.length === 0 && (
            <p className="text-muted-foreground py-3">Aún no hay validaciones hoy.</p>
          )}
        </div>
      </Card>

      {/* 3. Métricas consolidadas (abajo, por privacidad) */}
      <Card className="space-y-4 border-brand-blue/15 p-5 shadow-md">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs uppercase tracking-widest text-muted-foreground">
              Total recaudado hoy
            </p>
            <div className="text-4xl font-black">{money(totalToday)}</div>
          </div>
          <Button
            size="icon"
            variant="ghost"
            className="text-brand-blue hover:bg-brand-orange-light hover:text-brand-blue-dark"
            aria-label={hideMoney ? "Mostrar montos" : "Ocultar montos"}
            onClick={() => setHideMoney((v) => !v)}
          >
            {hideMoney ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-brand-blue/15 bg-card/80 p-3">
            <div className="flex items-center gap-2 text-xs uppercase tracking-widest text-muted-foreground">
              <Wallet className="w-4 h-4" /> Saldo Acumulado
            </div>
            <div className="text-2xl font-bold mt-1">{money(balance)}</div>
          </div>
          <div className="rounded-lg border border-brand-blue/15 bg-card/80 p-3">
            <div className="text-xs uppercase tracking-widest text-muted-foreground">
              Pasajes Hoy
            </div>
            <div className="text-2xl font-bold mt-1">{totalTickets}</div>
          </div>
        </div>
      </Card>
    </div>
  );
}
