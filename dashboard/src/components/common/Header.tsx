import React, { useEffect, useRef, useState } from 'react';
import { Menu, Search, Shield } from 'lucide-react';
import { NotificationCenter } from './NotificationCenter';
import { useAuth } from '../../contexts/AuthContext';

interface HeaderProps {
  title: string;
  onOpenMobileMenu: () => void;
  onOpenSearch: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  title,
  onOpenMobileMenu,
  onOpenSearch,
}) => {
  const { user } = useAuth();
  const avatarCanvasRef = useRef<HTMLCanvasElement>(null);
  const [avatarReady, setAvatarReady] = useState(false);

  // Render the Firebase profile photo through a canvas, matching the secure
  // avatar rendering used by the admin profile modal (no dynamic img src).
  useEffect(() => {
    const canvas = avatarCanvasRef.current;
    setAvatarReady(false);
    if (!canvas || !user?.photoURL) return;

    let cancelled = false;
    const paintAvatar = async () => {
      try {
        const parsed = new URL(user.photoURL as string);
        if (
          parsed.protocol !== 'https:' ||
          !['firebasestorage.googleapis.com', 'storage.googleapis.com'].includes(parsed.hostname)
        ) return;

        const response = await fetch(parsed.href, { mode: 'cors', credentials: 'omit' });
        if (!response.ok) return;
        const imageBlob = await response.blob();
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(imageBlob.type)) return;

        const bitmap = await createImageBitmap(imageBlob);
        if (cancelled) {
          bitmap.close();
          return;
        }

        const context = canvas.getContext('2d');
        if (context) {
          const side = Math.min(bitmap.width, bitmap.height);
          const sx = (bitmap.width - side) / 2;
          const sy = (bitmap.height - side) / 2;
          canvas.width = 128;
          canvas.height = 128;
          context.clearRect(0, 0, 128, 128);
          context.drawImage(bitmap, sx, sy, side, side, 0, 0, 128, 128);
          setAvatarReady(true);
        }
        bitmap.close();
      } catch (err) {
        if (!cancelled) console.warn('Could not render admin header avatar:', err);
      }
    };

    void paintAvatar();
    return () => { cancelled = true; };
  }, [user?.photoURL]);

  return (
    <header className="sticky top-0 z-30 bg-[#0d1017]/90 backdrop-blur-md border-b border-[#1f2633] px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between gap-3">
      <div className="flex items-center gap-3 min-w-0">
        <button
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 text-zinc-400 hover:text-zinc-100 rounded-xl hover:bg-[#141923] border border-transparent hover:border-[#1f2633] transition-colors cursor-pointer shrink-0"
          aria-label="فتح القائمة الجانبية"
        >
          <Menu className="w-5 h-5" />
        </button>

        <h1 className="text-base sm:text-lg lg:text-xl font-black text-zinc-100 truncate">
          {title}
        </h1>
      </div>

      {/* Global Quick Search Trigger (Ctrl+K) */}
      <button
        type="button"
        onClick={onOpenSearch}
        className="hidden md:flex items-center justify-between gap-4 w-72 lg:w-96 px-3.5 py-2 rounded-xl bg-[#090b10] hover:bg-[#0f131b] border border-[#1f2633] hover:border-amber-500/35 text-xs text-zinc-500 hover:text-zinc-300 transition-all cursor-pointer"
        aria-label="فتح البحث السريع"
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="truncate">ابحث عن صفحة، طلب، كابتن أو تاجر...</span>
        </span>
        <kbd className="px-1.5 py-0.5 rounded-md bg-[#141923] border border-[#1f2633] text-[10px] font-mono text-zinc-400 shrink-0">
          Ctrl+K
        </kbd>
      </button>

      <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
        <button
          type="button"
          onClick={onOpenSearch}
          className="md:hidden p-2 rounded-xl text-zinc-400 hover:text-zinc-100 bg-[#090b10] border border-[#1f2633] cursor-pointer"
          aria-label="فتح البحث السريع"
        >
          <Search className="w-4 h-4" />
        </button>

        <div
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-[11px] font-bold"
          title="النظام متصل ويعمل لحظياً"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
          <span>مباشر</span>
        </div>

        {/* Real-Time FCM & In-Dashboard Notification Center */}
        <NotificationCenter />

        <div className="hidden sm:flex items-center gap-2 pr-2 border-r border-[#1f2633]">
          <div
            className="w-8 h-8 rounded-full overflow-hidden bg-amber-500/15 border border-amber-500/35 text-amber-400 flex items-center justify-center text-xs font-black shrink-0"
            title="الصورة الشخصية لمسؤول النظام"
          >
            {avatarReady ? (
              <canvas
                ref={avatarCanvasRef}
                aria-label="الصورة الشخصية لمسؤول النظام"
                className="w-full h-full object-cover"
              />
            ) : (
              user?.displayName ? user.displayName.charAt(0) : <Shield className="w-3.5 h-3.5" />
            )}
            {!avatarReady && user?.photoURL && (
              <canvas ref={avatarCanvasRef} className="hidden" aria-hidden="true" />
            )}
          </div>
          <span className="hidden xl:inline text-xs font-bold text-zinc-200 max-w-[120px] truncate">
            {user?.displayName || 'مدير النظام'}
          </span>
        </div>
      </div>
    </header>
  );
};
