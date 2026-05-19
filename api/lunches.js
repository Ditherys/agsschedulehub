import { google }            from "googleapis";
import { getAuth, toA1Col } from "./_utils.js";

// ─── Config ─────────────────────────────────────────────────────────────────
function getLunchSpreadsheetId() {
  const id = process.env.LUNCHES_SPREADSHEET_ID;
  if (!id) throw new Error("LUNCHES_SPREADSHEET_ID environment variable is not set.");
  return id;
}

function getLunchSheetName() {
  return process.env.LUNCHES_SHEET_NAME || "LUNCHES";
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");

  try {
    const spreadsheetId = getLunchSpreadsheetId();
    const sheetName     = getLunchSheetName();
    const auth          = await getAuth();
    const sheets        = google.sheets({ version: "v4", auth });

    if (req.method === "GET") {
      const response = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `'${sheetName}'!A:ZZ`,
        valueRenderOption: "FORMATTED_VALUE",
        dateTimeRenderOption: "FORMATTED_STRING",
      });

      const allRows = response.data.values || [];
      if (!allRows.length) {
        return res.status(200).json({ dates: [], dayNames: [], agents: [], dateColStart: 3 });
      }

      // Scan every row. Col A = team name, col D = agent name.
      // Rows where col D is empty are day sub-headers — skip them rather than breaking.
      const SECTION_NAMES = ["LEGACY", "TAKAHAMI", "BANYAN"];
      const SECTION_SET   = new Set(SECTION_NAMES.map((s) => s.toLowerCase()));
      const agents   = [];
      const dates    = [];
      const dayNames = [];

      for (let i = 1; i < allRows.length; i++) {
        const row  = allRows[i];
        const colA = String(row[0] || "").trim();
        const name = String(row[3] || "").trim();
        if (!colA) continue;                                   // blank row — skip
        if (!SECTION_SET.has(colA.toLowerCase())) continue;   // not a team row — skip
        if (!name) continue;                                   // day sub-header — skip
        const team = SECTION_NAMES.find((t) => t.toLowerCase() === colA.toLowerCase()) || colA;
        agents.push({
          name,
          team,
          day:       String(row[1] || "").trim(),
          shiftLine: String(row[2] || "").trim(),
          sheetRow:  i + 1,
          values:    row.slice(4).map((v) => String(v ?? "")),
        });
      }

      console.log(`[Lunches] Returning ${agents.length} agents, ${dates.length} date columns`);
      return res.status(200).json({ dates, dayNames, agents, dateColStart: 5, sheetName, spreadsheetId });
    }

    if (req.method === "PUT") {
      const sheetRow     = parseInt(req.query?.sheetRow,     10);
      const dateColIndex = parseInt(req.query?.dateColIndex, 10);
      const dateColStart = parseInt(req.query?.dateColStart ?? "3", 10);
      if (!sheetRow || sheetRow < 2 || isNaN(dateColIndex) || dateColIndex < 0) {
        return res.status(400).json({ error: "Missing or invalid query params." });
      }
      let body = "";
      await new Promise((resolve) => { req.on("data", (c) => { body += c; }); req.on("end", resolve); });
      let value;
      try { value = JSON.parse(body).value ?? ""; }
      catch { return res.status(400).json({ error: "Invalid JSON body." }); }
      const colLetter = toA1Col(dateColStart + dateColIndex);
      const cellRange = `'${sheetName}'!${colLetter}${sheetRow}`;
      await sheets.spreadsheets.values.update({
        spreadsheetId, range: cellRange, valueInputOption: "USER_ENTERED",
        requestBody: { values: [[String(value)]] },
      });
      return res.status(200).json({ ok: true, sheetRow, dateColIndex, colLetter, cellRange, value });
    }

    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ error: "Method not allowed." });
  } catch (error) {
    return res.status(500).json({ error: error instanceof Error ? error.message : "Lunches API error." });
  }
}
