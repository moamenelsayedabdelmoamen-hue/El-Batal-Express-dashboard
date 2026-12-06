import React from 'react';
import { Menu, Shield, Sun, Moon } from 'lucide-react';
import { NotificationCenter } from './NotificationCenter';

interface HeaderProps {
  title: string;
  onOpenMobileMenu: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

export const Header: React.FC<HeaderProps> = ({ title, onOpenMobileMenu, theme, onToggleTheme }) => {
  const isDark = theme === 'dark';

  return (
    <header className="sticky top-0 z-20 bg-[#0d1017]/90 backdrop-blur-md border-b border-zinc-800/80 px-4 sm:px-6 py-3.5 flex items-center justify-between">
      <div className="flex items-center gap-3">
        <button
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 text-zinc-400 hover:text-zinc-100 rounded-xl hover:bg-zinc-800/60 transition-colors"
          aria-label="فتح القائمة الجانبية"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div>
          <h1 className="text-lg sm:text-xl font-black text-zinc-100">{title}</h1>
        </div>
      </div>

      <div className="flex items-center gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={onToggleTheme}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-700/80 bg-zinc-900/70 px-3 py-2 text-xs sm:text-sm font-bold text-zinc-200 hover:border-amber-500/50 hover:text-amber-400 transition-colors"
          aria-label={isDark ? 'تفعيل الوضع النهاري' : 'تفعيل الوضع الداكن'}
          title={isDark ? 'تفعيل الوضع النهاري' : 'تفعيل الوضع الداكن'}
        >
          {isDark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
          <span className="hidden sm:inline">{isDark ? 'الوضع النهاري' : 'الوضع الداكن'}</span>
        </button>
        <NotificationCenter />
        <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-bold">
          <Shield className="w-3.5 h-3.5" />
          <span>لوحة الإدارة</span>
        </div>
      </div>
    </header>
  );
};
