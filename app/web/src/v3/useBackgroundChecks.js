import { useEffect } from 'react';
import { fetchAllMarketData } from '@/services/marketDataService';
import { refreshWallet } from '@/services/walletService';
import { checkPortfolioChanges } from '@/services/notificationService';
import { checkAchievements } from '@/services/achievementsService';
import { checkAutoOrders } from '@/services/stopLossTakeProfitService';
import { checkPriceAlerts } from '@/services/priceAlertsService';
import { getTradingStatistics } from '@/services/tradingStatsService';

// The checks the old dashboard (Home.jsx) ran every 30 s while it was open: stop-loss / take-
// profit rules, price alerts, achievements and the "portfolio moved" notice.
export default function useBackgroundChecks(enabled = true) {
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const run = async () => {
      try {
        const [market, wallet] = await Promise.all([fetchAllMarketData(), refreshWallet()]);
        if (!alive || !wallet?.loaded) return;
        checkPortfolioChanges(wallet, market);
        checkAchievements(getTradingStatistics(), wallet);
        checkAutoOrders(market, wallet);
        checkPriceAlerts(market);
      } catch (e) {
        console.error('background checks:', e);
      }
    };
    run();
    const id = setInterval(run, 30000);
    return () => { alive = false; clearInterval(id); };
  }, [enabled]);
}
