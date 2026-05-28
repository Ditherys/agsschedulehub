import { google }                                    from "googleapis";
import { getAuth, toA1Col }                          from "./_utils.js";

// ─── Config ─────────────────────────────────────────────────────────────────
function getScheduleSpreadsheetId() {
  const id = process.env.SCHEDULE_SPREADSHEET_ID;
  if (!id) throw new Error("SCHEDULE_SPREADSHEET_ID environment variable is not set.");
  return id;
}

function getScheduleSheetName() {
  return process.env.SCHEDULE_SHEET_NAME || "SCHEDULES";
}

// ─── Handler ─────────────────────────────────────────────────────────────────
export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");

  try {
    const spreadsheetId = getScheduleSpreadsheetId();
    const sheetName     = getScheduleSheetName();
    const auth          = await getAuth();
    const sheets        = google.sheets({ version: "v4", auth });

    // ── GET: read & parse LEGACY section ────────────────────────────────────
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

      // Helper: find 0-based row index of a section header (checks col A and col B)
      function findSectionRow(name) {
        const up = name.toUpperCase();
        for (let i = 0; i < allRows.length; i++) {
          const valA = String(allRows[i][0] || "").trim().toUpperCase();
          const valB = String(allRows[i][1] || "").trim().toUpperCase();
          if (valA === up || valB === up) return i;
        }
        return -1;
      }

      const SECTION_NAMES = ["LEGACY", "TAKAHAMI", "BANYAN"];
      let dates = [], dayNames = [];
      const agents = [];

      for (const team of SECTION_NAMES) {
        const sectionIdx = findSectionRow(team);
        if (sectionIdx === -1) {
          console.warn(`[Schedule] Section "${team}" not found.`);
          continue;
        }
        console.log(`[Schedule] "${team}" header at row index ${sectionIdx} (sheet row ${sectionIdx + 1})`);

        // Collect dates from every section header — use whichever has the most
        // columns so a partially-filled section never hides future months.
        const sectionDates    = (allRows[sectionIdx] || []).slice(2).map((d) => String(d || "").trim());
        const sectionDayNames = (allRows[sectionIdx + 1] || []).slice(2).map((d) => String(d || "").trim());
        if (sectionDates.filter(Boolean).length > dates.filter(Boolean).length) {
          dates    = sectionDates;
          dayNames = sectionDayNames;
        }

        // Agent rows: skip rows with no name or no row-number (sub-headers /
        // merged-cell rows), but don't stop — continue until a next-team header
        // sentinel or end of sheet.
        for (let i = sectionIdx + 2; i < allRows.length; i++) {
          const row  = allRows[i];
          const colA = String(row[0] || "").trim();
          const name = String(row[1] || "").trim();
          // A row with a recognisable section name in col B signals a new team block — stop.
          if (name && SECTION_NAMES.includes(name)) break;
          if (!name || !colA) continue;
          agents.push({
            name,
            team,
            sheetRow: i + 1,
            values: row.slice(2).map((v) => String(v ?? "")),
            // Note: values may be shorter than dates if this team's columns don't
            // extend as far — the frontend treats missing indices as empty strings.
          });
        }
      }

      const dateColStart = 3; // Col C (1-based)

      console.log(`[Schedule] Returning ${agents.length} total agents across ${SECTION_NAMES.length} sections, ${dates.length} date columns`);
      return res.status(200).json({ dates, dayNames, agents, dateColStart, sheetName, spreadsheetId });
    }

    // ── PUT: update a single cell ────────────────────────────────────────────
    if (req.method === "PUT") {
      const sheetRow     = parseInt(req.query?.sheetRow,     10);
      const dateColIndex = parseInt(req.query?.dateColIndex, 10);
      const dateColStart = parseInt(req.query?.dateColStart ?? "3", 10);

      if (!sheetRow || sheetRow < 2 || isNaN(dateColIndex) || dateColIndex < 0) {
        return res.status(400).json({
          error: "Missing or invalid query params. Expected ?sheetRow=N&dateColIndex=M (sheetRow >= 2, dateColIndex >= 0).",
        });
      }

      let body = "";
      await new Promise((resolve) => {
        req.on("data", (chunk) => { body += chunk; });
        req.on("end", resolve);
      });

      let value;
      try { value = JSON.parse(body).value ?? ""; }
      catch { return res.status(400).json({ error: "Invalid JSON body. Expected { value: '...' }." }); }

      // Compute A1 range for this cell
      const col1based = dateColStart + dateColIndex;
      const colLetter = toA1Col(col1based);
      const cellRange = `'${sheetName}'!${colLetter}${sheetRow}`;

      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: cellRange,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[String(value)]] },
      });

      return res.status(200).json({ ok: true, sheetRow, dateColIndex, colLetter, cellRange, value });
    }

    res.setHeader("Allow", "GET, PUT");
    return res.status(405).json({ error: "Method not allowed." });

  } catch (error) {
    const message = error instanceof Error ? error.message : "Schedule API error.";
    return res.status(500).json({ error: message });
  }
}
