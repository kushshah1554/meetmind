'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';

const Toast = createContext<(message: string) => void>(() => {});
/** Shows a short message that goes away by itself. */
export const useToast = () => useContext(Toast);

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } }),
  );
  const [messages, setMessages] = useState<{ id: number; text: string }[]>([]);
  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setMessages((all) => [...all, { id, text }]);
    setTimeout(() => setMessages((all) => all.filter((m) => m.id !== id)), 5000);
  }, []);
  return (
    <QueryClientProvider client={client}>
      <Toast.Provider value={toast}>
        {children}
        <div
          aria-live="polite"
          className="pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col gap-2"
        >
          {messages.map((m) => (
            <p key={m.id} className="rounded-lg border bg-card px-4 py-2 text-sm shadow-md">
              {m.text}
            </p>
          ))}
        </div>
      </Toast.Provider>
    </QueryClientProvider>
  );
}
