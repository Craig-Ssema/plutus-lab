import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Toaster } from '@/components/ui/toaster';
import { useToast } from '@/components/ui/use-toast';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { getNotifyPrefs } from '@/services/notificationService';
import ProtectedRoute from './components/ProtectedRoute';
import NotificationToast from './components/NotificationToast';

// Every page is in the v3 design now (canvas "Plutus UI directions"); each one brings its own
// frame (src/v3/V3Frame), which also handles the signed-out header.
import WelcomePage from '@/pages/WelcomePage';
import AuthPage from '@/pages/AuthPage';
import PortfolioPage from '@/pages/PortfolioPage';
import HistoryPage from '@/pages/HistoryPage';
import MarketsPage from '@/pages/MarketsPage';
import TradePage from '@/pages/TradePage';
import ChartPage from '@/pages/ChartPage';
import CompetePage from '@/pages/CompetePage';
import CompetePlayPage from '@/pages/CompetePlayPage';
import HubPage from '@/pages/HubPage';
import NewsPage from '@/pages/NewsPage';
import ProfilePage from '@/pages/ProfilePage';
import SettingsPage from '@/pages/SettingsPage';
import LearnPage from '@/pages/LearnPage';
import SupportPage from '@/pages/SupportPage';
import AdminPage from '@/pages/AdminPage';
import SocPage from '@/pages/SocPage';

const AppContent = () => {
  const { session, loading } = useAuth();
  const { toast } = useToast();
  const location = useLocation();

  React.useEffect(() => {
    const onAlert = (event) => {
      const a = event.detail;
      if (!getNotifyPrefs().alerts) return;   // Settings -> Notifications
      toast({ title: 'Price alert',
              description: `${a.symbol} is now ${a.direction} ${a.targetPrice.toFixed(2)}. Current: ${a.triggeredPrice.toFixed(2)}` , duration: 6000 });
    };
    const onAuto = (event) => {
      const o = event.detail;
      toast({ title: o.type === 'STOP_LOSS' ? 'Stop loss filled' : 'Take profit filled',
              description: `Sold ${o.quantity} ${o.symbol} at ${o.executionPrice.toFixed(2)}. Realised ${o.pnl >= 0 ? '+' : '-'}$${Math.abs(o.pnl).toFixed(2)}.`, duration: 6000 });
    };
    window.addEventListener('priceAlertTriggered', onAlert);
    window.addEventListener('autoOrderExecuted', onAuto);
    return () => { window.removeEventListener('priceAlertTriggered', onAlert); window.removeEventListener('autoOrderExecuted', onAuto); };
  }, [toast]);

  if (loading) return null;
  const authed = !!session;
  const here = location.pathname + location.search;
  const signIn = <Navigate to="/signin" replace state={{ from: here }} />;
  const P = (el) => <ProtectedRoute>{el}</ProtectedRoute>;

  return (
    <>
      <Routes>
        {/* signed out */}
        <Route path="/" element={authed ? <Navigate to="/dashboard" replace /> : <WelcomePage />} />
        <Route path="/signin" element={authed ? <Navigate to={location.state?.from || '/dashboard'} replace /> : <AuthPage mode="in" />} />
        <Route path="/signup" element={authed ? <Navigate to="/dashboard" replace /> : <AuthPage mode="up" />} />

        {/* open to everyone */}
        <Route path="/markets" element={authed ? <MarketsPage /> : <WelcomePage markets />} />
        <Route path="/compete" element={<CompetePage />} />
        <Route path="/news" element={<NewsPage />} />
        <Route path="/learn" element={<LearnPage />} />
        <Route path="/learn/:slug" element={<LearnPage />} />
        <Route path="/support" element={<SupportPage />} />

        {/* signed in */}
        <Route path="/dashboard" element={P(<PortfolioPage />)} />
        <Route path="/history" element={P(<HistoryPage />)} />
        <Route path="/trade" element={authed ? <TradePage /> : signIn} />
        <Route path="/chart/:symbol" element={P(<ChartPage />)} />
        <Route path="/compete/:id" element={authed ? <CompetePlayPage /> : <Navigate to="/compete" replace />} />
        <Route path="/hub" element={authed ? <HubPage /> : <Navigate to="/news" replace />} />
        <Route path="/profile" element={P(<ProfilePage />)} />
        <Route path="/u/:username" element={P(<ProfilePage />)} />
        <Route path="/settings" element={P(<SettingsPage />)} />

        {/* admins: both pages check is_admin, and every endpoint they call enforces it on the server */}
        <Route path="/admin/security" element={P(<AdminPage />)} />
        <Route path="/admin/soc" element={P(<SocPage />)} />

        {/* old addresses, kept so links and bookmarks still land somewhere */}
        <Route path="/education" element={<Navigate to="/learn" replace />} />
        <Route path="/hub/news" element={<Navigate to={authed ? '/hub?tab=news' : '/news'} replace />} />
        <Route path="/hub/feed" element={<Navigate to="/hub" replace />} />
        <Route path="/hub/community" element={<Navigate to="/hub?tab=channels" replace />} />
        <Route path="/account/security" element={<Navigate to={{ pathname: '/settings', hash: '#security' }} replace />} />
        <Route path="/profile/edit" element={<Navigate to={{ pathname: '/settings', hash: '#profile' }} replace />} />
        <Route path="*" element={<Navigate to={authed ? '/dashboard' : '/'} replace />} />
      </Routes>
      <Toaster />
      <NotificationToast />
    </>
  );
};

function App() {
  return (
    <Router>
      <AppContent />
    </Router>
  );
}

export default App;
