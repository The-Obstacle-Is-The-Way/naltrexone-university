'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cn } from '@/lib/utils';

type NotificationTone = 'info' | 'success' | 'error';

type Notification = {
  id: string;
  message: string;
  tone: NotificationTone;
};

type NotifyInput = {
  message: string;
  tone?: NotificationTone;
  durationMs?: number;
};

type NotificationContextValue = {
  notify: (input: NotifyInput) => void;
  dismiss: (id: string) => void;
};

const NotificationContext = createContext<NotificationContextValue>({
  notify: () => undefined,
  dismiss: () => undefined,
});

const MAX_NOTIFICATIONS = 50;
// A message goes away by itself, so the time it stays follows its length: a
// moment to notice it, then about 14 characters a second.
const TIME_TO_NOTICE_MS = 1_500;
const READING_MS_PER_CHARACTER = 70;

function timeToRead(message: string): number {
  return TIME_TO_NOTICE_MS + message.length * READING_MS_PER_CHARACTER;
}

function createNotificationId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `toast_${Date.now()}_${Math.random().toString(16).slice(2)}`
  );
}

export function getToastClasses(tone: NotificationTone): string {
  if (tone === 'success') return 'border-success/60';
  if (tone === 'error') return 'border-destructive';
  return 'border-border dark:border-foreground/40';
}

// A tint lets through what is under it, so it lies on the message's solid
// card, never on the page.
function getToastTintClass(tone: NotificationTone): string | undefined {
  if (tone === 'success') return 'bg-success/10';
  if (tone === 'error') return 'bg-destructive/10';
  return undefined;
}

export function NotificationProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  const dismiss = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setNotifications((prev) =>
      prev.filter((notification) => notification.id !== id),
    );
  }, []);

  const notify = useCallback(
    ({
      message,
      tone = 'info',
      durationMs = timeToRead(message),
    }: NotifyInput) => {
      const id = createNotificationId();
      setNotifications((prev) => {
        const next = [...prev, { id, message, tone }];
        if (next.length <= MAX_NOTIFICATIONS) {
          return next;
        }

        const dropped = next.slice(0, next.length - MAX_NOTIFICATIONS);
        for (const notification of dropped) {
          const timer = timersRef.current.get(notification.id);
          if (timer) {
            clearTimeout(timer);
            timersRef.current.delete(notification.id);
          }
        }

        return next.slice(-MAX_NOTIFICATIONS);
      });

      if (durationMs > 0) {
        const timer = setTimeout(() => dismiss(id), durationMs);
        timersRef.current.set(id, timer);
      }
    },
    [dismiss],
  );

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current.values()) {
        clearTimeout(timer);
      }
      timersRef.current.clear();
    };
  }, []);

  const contextValue = useMemo(() => ({ notify, dismiss }), [notify, dismiss]);

  return (
    <NotificationContext.Provider value={contextValue}>
      {children}
      <div
        data-testid="app-toast-region"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4"
        aria-live="polite"
        aria-atomic="false"
      >
        <div className="w-full max-w-sm space-y-2">
          {notifications.map((notification) => (
            <output
              key={notification.id}
              data-testid="app-toast"
              role={notification.tone === 'error' ? 'alert' : 'status'}
              className={cn(
                'block overflow-hidden rounded-xl border bg-card text-foreground text-sm shadow-sm',
                getToastClasses(notification.tone),
              )}
            >
              <span
                className={cn(
                  'block px-4 py-3',
                  getToastTintClass(notification.tone),
                )}
              >
                {notification.message}
              </span>
            </output>
          ))}
        </div>
      </div>
    </NotificationContext.Provider>
  );
}

export function useNotification(): NotificationContextValue {
  return useContext(NotificationContext);
}
