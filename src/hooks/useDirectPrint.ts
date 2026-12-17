import { printReceipt } from '@/services/bluetooth';
import { roundWeight, isTwoDecimalScale } from '@/utils/weightUtils';
import type { MilkCollection } from '@/lib/supabase';
import { toast } from 'sonner';

interface DirectPrintOptions {
  companyName: string;
  printCopies: number;
  routeLabel?: string;
  periodLabel?: string;
  locationCode?: string;
  locationName?: string;
  memberRoute?: string;
  cumulativeFrequency?: number;
  cumulativeByProduct?: Array<{ icode: string; product_name: string; weight: number }>;
  showCumulativeFrequency?: boolean;
  clerkName: string;
  productName?: string;
  deliveredBy?: string;
  orgtype?: string;
  showProductName?: boolean;
}

/**
 * Directly print milk/produce receipts to Bluetooth printer without showing UI.
 * Handles multiple copies based on psettings.printOption.
 */
export const printMilkReceiptDirect = async (
  receipts: MilkCollection[],
  options: DirectPrintOptions
): Promise<{ success: boolean; error?: string }> => {
  if (receipts.length === 0) {
    return { success: false, error: 'No receipts to print' };
  }

  const { printCopies } = options;

  // If printCopies is 0, skip printing entirely
  if (printCopies === 0) {
    console.log('🖨️ Direct print: 0 copies configured, skipping print');
    return { success: true };
  }

  const first = receipts[0];
  const precision = isTwoDecimalScale() ? 2 : 1;
  const totalWeight = roundWeight(receipts.reduce((sum, r) => sum + roundWeight(Number(r.weight) || 0, precision), 0), precision);

  // Format collections for printing
  const collections = receipts.map((receipt, index) => ({
    index: index + 1,
    weight: receipt.weight,
    transrefno: receipt.reference_no || ''
  }));

  // OPTIMIZED: Print all copies with minimal delay between them
  // Use Promise.allSettled for parallel error handling
  let printSucceeded = false;
  const isSellProduce = first.transtype === 2;

  for (let copy = 0; copy < printCopies; copy++) {
    try {
      const result = await printReceipt({
        companyName: options.companyName,
        farmerName: first.farmer_name,
        farmerId: first.farmer_id,
        route: first.route,
        memberRoute: options.memberRoute || first.route,
        routeLabel: options.routeLabel,
        // Use session_descript for display if available, otherwise fall back to session code
        session: first.session_descript || first.session,
        periodLabel: options.periodLabel,
        productName: options.productName || first.product_name,
        uploadRefNo: first.uploadrefno || first.reference_no,
        collectorName: options.clerkName,
        deliveredBy: options.deliveredBy,
        collections,
        cumulativeFrequency: (options.showCumulativeFrequency && !isSellProduce) ? options.cumulativeFrequency : undefined,
        cumulativeByProduct: (options.showCumulativeFrequency && !isSellProduce) ? options.cumulativeByProduct : undefined,
        locationCode: options.locationCode,
        locationName: options.locationName,
        collectionDate: new Date(first.collection_date),
        receiptTitle: isSellProduce ? 'PURCHASE RECEIPT' : 'CUSTOMER DELIVERY RECEIPT',
        totalLabel: 'Total Weight [Kgs]',
        orgtype: options.orgtype,
        showProductName: options.showProductName
      });

      if (!result.success) {
        // If no printer connected, show info but don't fail
        if (result.error?.includes('No printer connected')) {
          toast.info('No Bluetooth printer connected. Receipt saved for reprinting.');
          return { success: true };
        }
        // Continue trying remaining copies even if one fails
        console.warn(`Print copy ${copy + 1} failed:`, result.error);
      } else {
        printSucceeded = true;
      }

      // Delay between copies (3000ms delay gives time to tear/cut first receipt)
      if (copy < printCopies - 1) {
        await new Promise(resolve => setTimeout(resolve, 3000));
      }
    } catch (err) {
      console.warn(`Print copy ${copy + 1} error:`, err);
    }
  }

  if (printSucceeded) {
    toast.success(`Receipt printed (${printCopies} ${printCopies === 1 ? 'copy' : 'copies'})`);
  }
  return { success: true };
};
