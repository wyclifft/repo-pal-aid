/**
 * DeliCoop101 USSD Statement Service
 *
 * Supports:
 * 1. Dairy Cooperatives (orgtype = 'D'):
 *    - Option 1: Today (AM/PM CAN Breakdown)
 *    - Option 2: This Month (AM/PM CAN Breakdown)
 *    - Option 3: Previous Month (AM/PM CAN Breakdown)
 *    - Option 4: Current Year (If enabled via psettings)
 *    - Option X: Exit
 *
 * 2. Coffee Cooperatives (orgtype = 'C'):
 *    - Option 1: Today
 *    - Option 2: Current Season (from Seasons table)
 *    - Option 3: Previous Season (from Seasons table)
 *    - Option 4: Current Year (If enabled via psettings)
 *    - Option X: Exit
 *
 * Note: Total Amount (KSh) is omitted from statements, but Credit descriptions/amounts are included.
 */

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

/**
 * Normalizes Kenyan phone numbers into multiple matching variants.
 */
function normalizePhoneVariants(phoneInput) {
  if (!phoneInput) return { raw: '', variants: [], last9: '' };

  const raw = String(phoneInput).trim();
  const digitsOnly = raw.replace(/\D/g, '');
  if (!digitsOnly) return { raw, variants: [raw], last9: '' };

  const last9 = digitsOnly.length >= 9 ? digitsOnly.slice(-9) : digitsOnly;
  const v0 = '0' + last9;
  const v254 = '254' + last9;
  const vPlus = '+254' + last9;

  const set = new Set([raw, digitsOnly, v0, v254, vPlus, last9]);
  const variants = Array.from(set).filter(Boolean);

  return { raw, variants, last9 };
}

/**
 * Safely masks phone numbers for logging.
 */
function maskPhoneNumber(phone) {
  if (!phone) return 'N/A';
  const str = String(phone).trim();
  if (str.length <= 6) return '****';
  return str.slice(0, 4) + '****' + str.slice(-4);
}

/**
 * Look up farmer from existing `cm_members` table by phone number.
 */
async function findFarmerByPhone(pool, phoneNumber) {
  const norm = normalizePhoneVariants(phoneNumber);
  if (!norm.last9) return null;

  const query = `
    SELECT
      mcode,
      IFNULL(descript, mcode) AS descript,
      IFNULL(tel, '') AS tel,
      ccode,
      IFNULL(route, '') AS route,
      IFNULL(crbal, '') AS crbal
    FROM cm_members
    WHERE TRIM(tel) IN (${norm.variants.map(() => '?').join(',')})
       OR (LENGTH(TRIM(tel)) >= 9 AND RIGHT(REPLACE(REPLACE(TRIM(tel), ' ', ''), '-', ''), 9) = ?)
    LIMIT 1
  `;

  const params = [...norm.variants, norm.last9];
  const [rows] = await pool.query(query, params);

  if (rows && rows.length > 0) {
    return {
      mcode: rows[0].mcode,
      descript: rows[0].descript,
      tel: rows[0].tel,
      ccode: rows[0].ccode,
      route: rows[0].route,
      crbal: rows[0].crbal
    };
  }
  return null;
}

/**
 * Checks USSD status, orgtype, and whether to show 'Current Year' from psettings.
 */
async function getCompanyOrgtypeAndStatus(pool, ccode) {
  if (!ccode) return { orgtype: 'D', ussdActive: false, showYearly: false };
  try {
    const [rows] = await pool.query(
      "SELECT IFNULL(orgtype, 'D') AS orgtype, IFNULL(ussd_active, 0) AS ussd_active, IFNULL(show_yearly_ussd, 0) AS show_yearly_ussd FROM psettings WHERE cno = ? LIMIT 1",
      [ccode]
    );
    if (rows && rows.length > 0) {
      return {
        orgtype: String(rows[0].orgtype || 'D').trim().toUpperCase(),
        ussdActive: Number(rows[0].ussd_active || 0) === 1,
        showYearly: Number(rows[0].show_yearly_ussd || 0) === 1
      };
    }
    return { orgtype: 'D', ussdActive: false, showYearly: false };
  } catch (err) {
    console.warn('[USSD] psettings orgtype/ussd_active lookup warning:', err?.message || err);
    return { orgtype: 'D', ussdActive: false, showYearly: false };
  }
}

/**
 * Returns current date/time adjusted to Africa/Nairobi timezone (UTC+3).
 */
function getKenyaNow() {
  const d = new Date();
  const utcMs = d.getTime() + (d.getTimezoneOffset() * 60000);
  return new Date(utcMs + (3 * 3600000));
}

function formatDateYMD(d) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Calculates start and end date ranges for standard time periods.
 */
function getPeriodRanges() {
  const now = getKenyaNow();
  const currentYear = now.getFullYear();
  const currentMonthIdx = now.getMonth();

  // This Month
  const thisMonthStart = `${currentYear}-${String(currentMonthIdx + 1).padStart(2, '0')}-01 00:00:00`;
  const lastDayThisMonth = new Date(currentYear, currentMonthIdx + 1, 0).getDate();
  const thisMonthEnd = `${currentYear}-${String(currentMonthIdx + 1).padStart(2, '0')}-${String(lastDayThisMonth).padStart(2, '0')} 23:59:59`;

  // Previous Month
  let prevYear = currentYear;
  let prevMonthIdx = currentMonthIdx - 1;
  if (prevMonthIdx < 0) {
    prevMonthIdx = 11;
    prevYear -= 1;
  }
  const prevMonthStart = `${prevYear}-${String(prevMonthIdx + 1).padStart(2, '0')}-01 00:00:00`;
  const lastDayPrevMonth = new Date(prevYear, prevMonthIdx + 1, 0).getDate();
  const prevMonthEnd = `${prevYear}-${String(prevMonthIdx + 1).padStart(2, '0')}-${String(lastDayPrevMonth).padStart(2, '0')} 23:59:59`;

  // Current Year
  const currentYearStart = `${currentYear}-01-01 00:00:00`;
  const currentYearEnd = `${currentYear}-12-31 23:59:59`;

  return {
    thisMonth: { label: `${MONTH_NAMES[currentMonthIdx]} ${currentYear}`, start: thisMonthStart, end: thisMonthEnd },
    prevMonth: { label: `${MONTH_NAMES[prevMonthIdx]} ${prevYear}`, start: prevMonthStart, end: prevMonthEnd },
    currentYear: { label: `Year ${currentYear}`, start: currentYearStart, end: currentYearEnd }
  };
}

/**
 * Parses the crbal string from cm_members (e.g. "STORE#1500,AI#800")
 * into descriptive items and a total amount.
 */
function parseCrbal(crbalString) {
  if (!crbalString || typeof crbalString !== 'string') {
    return { creditItems: [], totalCreditAmount: 0 };
  }

  let totalCreditAmount = 0;
  const creditItems = [];

  crbalString.split(',').forEach(entry => {
    const parts = entry.trim().split('#');
    if (parts.length >= 2) {
      const code = parts[0].trim();
      const val = parseFloat(parts[1]);
      if (isFinite(val) && val > 0) {
        totalCreditAmount += val;
        // Map common codes to more readable names if possible, else use the code itself
        const displayName = code === 'CR01' ? 'Store' : (code === 'CR02' ? 'AI' : code);
        creditItems.push(`${displayName}: KSh ${val.toLocaleString('en-US', {minimumFractionDigits: 2})}`);
      }
    }
  });

  return { creditItems, totalCreditAmount };
}

/**
 * Query Dairy (orgtype = 'D') statement with CAN / Session breakdown.
 */
async function getDairyStatementWithCanBreakdown(pool, farmer, periodKey) {
  const { mcode, ccode, descript } = farmer;
  const periods = getPeriodRanges();

  let periodLabel = 'Today';
  let dateFilterSql = ' AND DATE(transdate) = DATE(?)';
  let queryParams = [mcode, ccode, formatDateYMD(getKenyaNow())];

  if (periodKey === 'this_month') {
    periodLabel = periods.thisMonth.label;
    dateFilterSql = ' AND transdate >= ? AND transdate <= ?';
    queryParams = [mcode, ccode, periods.thisMonth.start, periods.thisMonth.end];
  } else if (periodKey === 'prev_month') {
    periodLabel = periods.prevMonth.label;
    dateFilterSql = ' AND transdate >= ? AND transdate <= ?';
    queryParams = [mcode, ccode, periods.prevMonth.start, periods.prevMonth.end];
  } else if (periodKey === 'current_year') {
    periodLabel = periods.currentYear.label;
    dateFilterSql = ' AND transdate >= ? AND transdate <= ?';
    queryParams = [mcode, ccode, periods.currentYear.start, periods.currentYear.end];
  }

  const query = `
    SELECT
      UPPER(TRIM(COALESCE(NULLIF(CAN, ''), NULLIF(session, ''), 'AM'))) AS can_name,
      COUNT(*) AS delivery_count,
      IFNULL(SUM(weight), 0) AS total_qty
    FROM transactions
    WHERE memberno = ?
      AND ccode = ?
      AND Transtype = 1
      ${dateFilterSql}
    GROUP BY UPPER(TRIM(COALESCE(NULLIF(CAN, ''), NULLIF(session, ''), 'AM')))
  `;

  const [rows] = await pool.query(query, queryParams);

  let amQty = 0;
  let pmQty = 0;
  let totalQty = 0;
  let deliveryCount = 0;

  if (rows && rows.length > 0) {
    for (const row of rows) {
      const canName = String(row.can_name || 'AM').toUpperCase();
      const qty = Number(row.total_qty || 0);
      const cnt = Number(row.delivery_count || 0);

      deliveryCount += cnt;
      totalQty += qty;

      if (canName.includes('PM') || canName.includes('EVENING')) {
        pmQty += qty;
      } else {
        amQty += qty;
      }
    }
  }

  return {
    farmerName: descript,
    periodLabel,
    amQty,
    pmQty,
    totalQty,
    deliveryCount
  };
}

/**
 * Query Coffee (orgtype = 'C') Today's statement.
 */
async function getCoffeeTodayStatement(pool, farmer) {
  const { mcode, ccode, descript } = farmer;
  const todayYmd = formatDateYMD(getKenyaNow());
  const dateFilterSql = ' AND DATE(transdate) = DATE(?)';
  const queryParams = [mcode, ccode, todayYmd];

  const txQuery = `
    SELECT
      COUNT(*) AS delivery_count,
      IFNULL(SUM(weight), 0) AS total_qty
    FROM transactions
    WHERE memberno = ?
      AND ccode = ?
      AND Transtype = 1
      ${dateFilterSql}
  `;

  const [rows] = await pool.query(txQuery, queryParams);

  let deliveryCount = 0;
  let totalQty = 0;

  if (rows && rows.length > 0) {
    deliveryCount = Number(rows[0].delivery_count || 0);
    totalQty = Number(rows[0].total_qty || 0);
  }

  return {
    farmerName: descript,
    periodLabel: `Today (${todayYmd})`,
    deliveryCount,
    totalQty
  };
}

/**
 * Query Coffee (orgtype = 'C') Season statement from Seasons table.
 */
async function getCoffeeSeasonStatement(pool, farmer, isPrevious = false) {
  const { mcode, ccode, descript } = farmer;

  let seasonLabel = isPrevious ? 'Previous Season' : 'Current Season';
  let dateFilterSql = '';
  let queryParams = [mcode, ccode];

  try {
    const offset = isPrevious ? 1 : 0;
    const [seasonRows] = await pool.query(
      `SELECT scode, descript, datefrom, dateto
       FROM Seasons
       WHERE ccode = ? AND datefrom <= NOW()
       ORDER BY datefrom DESC
       LIMIT 1 OFFSET ?`,
      [ccode, offset]
    );

    if (seasonRows && seasonRows.length > 0) {
      const s = seasonRows[0];
      seasonLabel = s.descript || s.scode || seasonLabel;
      dateFilterSql = ' AND transdate >= ? AND transdate <= ?';
      queryParams.push(s.datefrom, s.dateto);
    }
  } catch (err) {
    console.warn('[USSD] Seasons table query failed, falling back to all-time range:', err?.message || err);
  }

  const txQuery = `
    SELECT
      COUNT(*) AS delivery_count,
      IFNULL(SUM(weight), 0) AS total_qty
    FROM transactions
    WHERE memberno = ?
      AND ccode = ?
      AND Transtype = 1
      ${dateFilterSql}
  `;

  const [rows] = await pool.query(txQuery, queryParams);

  let deliveryCount = 0;
  let totalQty = 0;

  if (rows && rows.length > 0) {
    deliveryCount = Number(rows[0].delivery_count || 0);
    totalQty = Number(rows[0].total_qty || 0);
  }

  return {
    farmerName: descript,
    periodLabel: seasonLabel,
    deliveryCount,
    totalQty
  };
}

/**
 * Builds dynamic menu options based on company settings.
 */
function buildMenuOptions(orgtype, showYearly) {
  const options = [];
  if (orgtype === 'C') {
    options.push({ key: 'today', label: 'Today' });
    options.push({ key: 'current_season', label: 'Current Season' });
    options.push({ key: 'prev_season', label: 'Previous Season' });
  } else {
    options.push({ key: 'today', label: 'Today' });
    options.push({ key: 'this_month', label: 'This Month' });
    options.push({ key: 'prev_month', label: 'Previous Month' });
  }
  options.push({ key: 'credits', label: 'My Credits' });
  if (showYearly) {
    options.push({ key: 'current_year', label: 'Current Year' });
  }
  return options;
}

/**
 * Returns main menu response string dynamically.
 */
function getMainMenuText(orgtype, showYearly, invalid = false) {
  const header = invalid ? 'CON Invalid option.\nPlease select:' : 'CON DeliCoop101';
  const options = buildMenuOptions(orgtype, showYearly);

  const lines = [header, ''];
  options.forEach((opt, idx) => {
    lines.push(`${idx + 1}. ${opt.label}`);
  });
  lines.push(`${options.length + 1}. Exit`);

  return lines.join('\n');
}

/**
 * Formats Dairy statement response.
 */
function formatDairyStatementResponse(data, exitIdx) {
  const formattedAm = data.amQty.toFixed(2);
  const formattedPm = data.pmQty.toFixed(2);
  const formattedTotal = data.totalQty.toFixed(2);

  const lines = [
    'CON DeliCoop101',
    'Dairy Statement',
    `Farmer: ${data.farmerName}`,
    `Period: ${data.periodLabel}`,
    '',
    'CAN Breakdown:',
    `AM: ${formattedAm} Kg`,
    `PM: ${formattedPm} Kg`,
    '',
    `Deliveries: ${data.deliveryCount}`,
    `Total Qty: ${formattedTotal} Kg`
  ];

  lines.push('');
  lines.push('0. Main Menu');
  lines.push(`${exitIdx}. Exit`);

  return lines.join('\n');
}

/**
 * Formats Coffee statement summary response.
 */
function formatStatementResponse(data, exitIdx) {
  const formattedQty = data.totalQty.toFixed(2);

  const lines = [
    'CON DeliCoop101',
    'Statement',
    `Farmer: ${data.farmerName}`,
    `Period: ${data.periodLabel}`,
    `Deliveries: ${data.deliveryCount}`,
    `Total Qty: ${formattedQty} Kg`
  ];

  lines.push('');
  lines.push('0. Main Menu');
  lines.push(`${exitIdx}. Exit`);

  return lines.join('\n');
}

/**
 * Formats Credits response.
 */
function formatCreditsResponse(farmerName, credits, exitIdx) {
  const lines = [
    'CON DeliCoop101',
    'My Credits',
    `Farmer: ${farmerName}`,
    ''
  ];

  if (credits.totalCreditAmount > 0) {
    lines.push(...credits.creditItems);
    lines.push('');
    lines.push(`Total Cr: KSh ${credits.totalCreditAmount.toLocaleString('en-US', {minimumFractionDigits: 2})}`);
  } else {
    lines.push('You have no outstanding credits.');
  }

  lines.push('');
  lines.push('0. Main Menu');
  lines.push(`${exitIdx}. Exit`);

  return lines.join('\n');
}

/**
 * Returns termination text.
 */
function getExitText() {
  return 'END Thank you for using DeliCoop101.';
}

/**
 * Returns unknown phone number text.
 */
function getUnregisteredText() {
  return 'END Phone number not registered. Please contact DeliCoop101 administration.';
}

/**
 * Returns disabled service text.
 */
function getDisabledServiceText() {
  return 'END USSD statement service is not active for your cooperative. Please contact management.';
}

/**
 * Returns technical failure text.
 */
function getErrorText() {
  return 'END Service temporarily unavailable. Please try again later.';
}

/**
 * Processes an incoming USSD request session.
 */
async function handleUssdSession({ pool, sessionId, serviceCode, phoneNumber, text }) {
  // 1. Identify farmer
  const farmer = await findFarmerByPhone(pool, phoneNumber);
  if (!farmer) {
    return getUnregisteredText();
  }

  // 2. Fetch config
  const { orgtype, ussdActive, showYearly } = await getCompanyOrgtypeAndStatus(pool, farmer.ccode);
  if (!ussdActive) {
    return getDisabledServiceText();
  }

  const options = buildMenuOptions(orgtype, showYearly);
  const exitIdx = options.length + 1;

  // 3. Tokenize USSD input string
  const tokens = text ? String(text).split('*').map(s => s.trim()).filter(Boolean) : [];

  if (tokens.length === 0) {
    return getMainMenuText(orgtype, showYearly, false);
  }

  // 4. Process state navigation
  let currentKey = 'MAIN_MENU';

  for (const token of tokens) {
    if (currentKey === 'MAIN_MENU' || currentKey === 'INVALID_MENU') {
      const idx = parseInt(token, 10) - 1;
      if (idx >= 0 && idx < options.length) {
        currentKey = options[idx].key;
      } else if (idx + 1 === exitIdx) {
        currentKey = 'EXIT';
      } else {
        currentKey = 'INVALID_MENU';
      }
    } else {
      // In sub-menu (statement view)
      if (token === '0') {
        currentKey = 'MAIN_MENU';
      } else if (parseInt(token, 10) === exitIdx) {
        currentKey = 'EXIT';
      } else {
        currentKey = 'INVALID_MENU';
      }
    }
  }

  // 5. Generate response based on state
  if (currentKey === 'MAIN_MENU') {
    return getMainMenuText(orgtype, showYearly, false);
  }
  if (currentKey === 'INVALID_MENU') {
    return getMainMenuText(orgtype, showYearly, true);
  }
  if (currentKey === 'EXIT') {
    return getExitText();
  }

  // Handle selected option dynamically
  if (orgtype === 'C') {
    if (currentKey === 'today') {
      const data = await getCoffeeTodayStatement(pool, farmer);
      return formatStatementResponse(data, exitIdx);
    }
    if (currentKey === 'current_season') {
      const data = await getCoffeeSeasonStatement(pool, farmer, false);
      return formatStatementResponse(data, exitIdx);
    }
    if (currentKey === 'prev_season') {
      const data = await getCoffeeSeasonStatement(pool, farmer, true);
      return formatStatementResponse(data, exitIdx);
    }
  } else {
    // Dairy statements all use the CAN breakdown
    if (['today', 'this_month', 'prev_month', 'current_year'].includes(currentKey)) {
      const data = await getDairyStatementWithCanBreakdown(pool, farmer, currentKey);
      return formatDairyStatementResponse(data, exitIdx);
    }
  }

  if (currentKey === 'credits') {
    const credits = parseCrbal(farmer.crbal);
    return formatCreditsResponse(farmer.descript, credits, exitIdx);
  }

  // Current Year for Coffee (fallback if enabled)
  if (currentKey === 'current_year' && orgtype === 'C') {
    // We reuse the period logic from dairy but without CAN breakdown
    const periods = getPeriodRanges();
    const dateFilterSql = ' AND transdate >= ? AND transdate <= ?';
    const queryParams = [farmer.mcode, farmer.ccode, periods.currentYear.start, periods.currentYear.end];

    const [rows] = await pool.query(
      `SELECT COUNT(*) AS delivery_count, IFNULL(SUM(weight), 0) AS total_qty FROM transactions WHERE memberno = ? AND ccode = ? AND Transtype = 1 ${dateFilterSql}`,
      queryParams
    );

    return formatStatementResponse({
      farmerName: farmer.descript,
      periodLabel: periods.currentYear.label,
      deliveryCount: rows[0].delivery_count || 0,
      totalQty: Number(rows[0].total_qty || 0)
    }, exitIdx);
  }

  return getMainMenuText(orgtype, showYearly, true);
}

module.exports = {
  handleUssdSession,
  findFarmerByPhone,
  getCompanyOrgtypeAndStatus,
  getDairyStatementWithCanBreakdown,
  getCoffeeTodayStatement,
  getCoffeeSeasonStatement,
  normalizePhoneVariants,
  maskPhoneNumber,
  getMainMenuText,
  formatDairyStatementResponse,
  formatStatementResponse,
  getExitText,
  getUnregisteredText,
  getDisabledServiceText,
  getErrorText
};
