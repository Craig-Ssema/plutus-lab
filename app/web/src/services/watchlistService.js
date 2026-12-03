import { supabase } from '@/lib/customSupabaseClient';

// Unified, Supabase-backed watchlist.

const getUserId = async () => {
  const { data: { user } } = await supabase.auth.getUser();
  return user?.id || null;
};

export const getWatchlist = async () => {
  try {
    const userId = await getUserId();
    if (!userId) return [];

    const { data, error } = await supabase
      .from('user_watchlist')
      .select('symbol, name, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    return data || [];
  } catch (error) {
    console.error('Error loading watchlist:', error);
    return [];
  }
};

export const addToWatchlist = async (symbol, name) => {
  try {
    const userId = await getUserId();
    if (!userId) return { success: false, error: 'Not signed in' };

    const { error } = await supabase
      .from('user_watchlist')
      .insert({ user_id: userId, symbol, name });

    if (error) {
      if (error.code === '23505') {
        return { success: false, error: 'Already in watchlist' };
      }
      throw error;
    }
    return { success: true };
  } catch (error) {
    console.error('Error adding to watchlist:', error);
    return { success: false, error: error.message };
  }
};

export const removeFromWatchlist = async (symbol) => {
  try {
    const userId = await getUserId();
    if (!userId) return { success: false, error: 'Not signed in' };

    const { error } = await supabase
      .from('user_watchlist')
      .delete()
      .eq('user_id', userId)
      .eq('symbol', symbol);

    if (error) throw error;
    return { success: true };
  } catch (error) {
    console.error('Error removing from watchlist:', error);
    return { success: false, error: error.message };
  }
};

export const isInWatchlist = async (symbol) => {
  const watchlist = await getWatchlist();
  return watchlist.some(item => item.symbol === symbol);
};

// One-time migration: carry any old localStorage watchlist into the database
export const migrateLocalWatchlist = async () => {
  try {
    const stored = localStorage.getItem('plutus_watchlist');
    if (!stored) return;
    const items = JSON.parse(stored);
    if (!Array.isArray(items) || items.length === 0) {
      localStorage.removeItem('plutus_watchlist');
      return;
    }
    for (const item of items) {
      if (item?.symbol) {
        await addToWatchlist(item.symbol, item.name || item.symbol);
      }
    }
    localStorage.removeItem('plutus_watchlist');
    console.log(`Migrated ${items.length} watchlist items to your account`);
  } catch (error) {
    console.error('Watchlist migration failed:', error);
  }
};

export const clearWatchlist = async () => {
  try {
    const userId = await getUserId();
    if (!userId) return { success: false, error: 'Not signed in' };
    const { error } = await supabase.from('user_watchlist').delete().eq('user_id', userId);
    if (error) throw error;
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
};

export default {
  getWatchlist,
  addToWatchlist,
  removeFromWatchlist,
  isInWatchlist,
  clearWatchlist,
  migrateLocalWatchlist
};
