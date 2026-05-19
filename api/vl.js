import { google }    from "googleapis";
import { getAuth }   from "./_utils.js";

function getSpreadsheetId() {
  const id = process.env.SCHEDULE_SPREADSHEET_ID;
  if (!id) throw new Error("SCHEDULE_SPREADSHEET_ID environment variable is not set.");
  return id;
}

function getSheetName() {
  return process.env.VL_CALENDAR_SHEET_NAME || "VL CALENDAR";
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed." });
  }

  try {
    const spreadsheetId = getSpreadsheetId();
    const sheetName     = getSheetName();
    const auth   = await getAuth();
    const sheets = google.sheets({ version: "v4", auth });

    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${sheetName}'!A:B`,
      valueRenderOption: "FORMATTED_VALUE",
    });

    const rows    = response.data.values || [];
    const entries = [];

    // Row 0 is the header ("VL Date", "Agent Name") — skip it
    for (let i = 1; i < rows.length; i++) {
      const date = String(rows[i][0] || "").trim();
      const name = String(rows[i][1] || "").trim();
      if (date && name) entries.push({ date, name });
    }

    console.log(`[VL Calendar] Returning ${entries.length} entries from '${sheetName}'`);
    return res.status(200).json({ entries, sheetName, spreadsheetId });
  } catch (error) {
    const message = error instanceof Error ? error.message : "VL Calendar API error.";
    return res.status(500).json({ error: message });
  }
}
