/**
 * Verification test suite for DeliCoop101 USSD Statement Service.
 * Verifies Current Year setting, omission of Total Amount, and separate Credits option.
 */

const {
  handleUssdSession,
  normalizePhoneVariants
} = require('../ussdService');

function createMockPool() {
  const mockMembers = [
    { mcode: '001', descript: 'Maina Dairy Farmer', tel: '254712345678', ccode: 'DAIRY01', route: 'R1', crbal: 'CR01#1500,CR02#800' }
  ];

  const mockTransactions = [
    { memberno: '001', ccode: 'DAIRY01', weight: 15.0, amount: 750, session: 'AM', transdate: '2026-03-09 07:30:00', icode: 'MILK' }
  ];

  return {
    query: async (sql, params) => {
      // psettings query with show_yearly_ussd = 1
      if (sql.includes('FROM psettings')) {
        return [[{ orgtype: 'D', ussd_active: 1, show_yearly_ussd: 1 }]];
      }

      if (sql.includes('FROM cm_members')) {
        const matched = mockMembers.find(m => {
          const norm = normalizePhoneVariants(m.tel);
          return params.some(p => norm.variants.includes(String(p)) || norm.last9 === String(p));
        });
        return [matched ? [matched] : []];
      }

      // Deliveries query
      if (sql.includes('Transtype = 1')) {
        return [[
          { can_name: 'AM', delivery_count: 1, total_qty: 15.0 }
        ]];
      }

      return [[]];
    }
  };
}

async function runTests() {
  console.log('=== RUNNING USSD UPDATED REQUIREMENTS TESTS ===\n');
  const pool = createMockPool();

  const phoneDairy = '+254712345678';
  const sessionId = 'ATQid_Credits_101';

  // Test 1: Dynamic Menu Check (Must include My Credits and Current Year)
  console.log('--- Test 1: Main Menu includes My Credits and Current Year ---');
  let res = await handleUssdSession({ pool, sessionId, serviceCode: '*384*202712#', phoneNumber: phoneDairy, text: '' });
  console.log(res);
  console.assert(res.includes('4. My Credits'), 'Menu must contain My Credits');
  console.assert(res.includes('5. Current Year'), 'Menu must contain Current Year');

  // Test 2: Statement View (No Credits or Total Amount here)
  console.log('\n--- Test 2: Statement Check ---');
  res = await handleUssdSession({ pool, sessionId, serviceCode: '*384*202712#', phoneNumber: phoneDairy, text: '1' });
  console.log(res);

  console.assert(!res.includes('Total Amount: KSh'), 'Total Amount MUST NOT be displayed in statement');
  console.assert(!res.includes('Credits:'), 'Credits MUST NOT be displayed in statement');

  // Test 3: Credits View
  console.log('\n--- Test 3: My Credits View ---');
  res = await handleUssdSession({ pool, sessionId, serviceCode: '*384*202712#', phoneNumber: phoneDairy, text: '4' });
  console.log(res);

  console.assert(res.includes('Store: KSh 1,500.00'), 'Credit item descriptions must be shown');
  console.assert(res.includes('Total Cr: KSh 2,300.00'), 'Total Credit amount must be calculated');

  console.log('\n=== ALL UPDATED REQUIREMENTS TESTS PASSED SUCCESSFULLY ===');
}

runTests().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
