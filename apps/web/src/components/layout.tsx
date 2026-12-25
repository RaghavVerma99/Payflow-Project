import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  CreditCard,
  Home,
  KeyRound,
  BookOpen,
  LogOut,
  ReceiptText,
  Webhook,
} from "lucide-react";
import { useAuth } from "../lib/auth";
import { cn } from "../lib/utils";
import { Button } from "./ui";

const NAV = [
  { to: "/", label: "Overview", icon: Home },
  { to: "/payments", label: "Payments", icon: CreditCard },
  { to: "/refunds", label: "Refunds", icon: ReceiptText },
  { to: "/ledger", label: "Ledger", icon: BookOpen },
  { to: "/webhooks", label: "Webhooks", icon: Webhook },
  { to: "/api-keys", label: "API keys", icon: KeyRound },
];

export function Logo({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 font-semibold tracking-tight",
        className,
      )}
    >
      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground text-sm">
        P
      </div>
      <span>PayFlow</span>
    </div>
  );
}

export function AppShell() {
  const { merchant, logout } = useAuth();
  const location = useLocation();
  const title =
    NAV.find((item) =>
      item.to === "/"
        ? location.pathname === "/"
        : location.pathname.startsWith(item.to),
    )?.label ?? "Console";

  return (
    <div className="min-h-dvh bg-background text-foreground md:grid md:grid-cols-[240px_1fr]">
      <aside className="border-b border-border/70 bg-card/40 md:min-h-dvh md:border-b-0 md:border-r">
        <div className="flex h-full flex-col p-4">
          <div className="px-2 py-3">
            <Logo />
            <p className="mt-2 text-xs text-muted-foreground">
              Payment simulator console
            </p>
          </div>

          <nav className="mt-4 space-y-1">
            {NAV.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
                      isActive
                        ? "bg-primary/10 text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )
                  }
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>

          <div className="mt-auto rounded-lg border border-border/70 bg-background/60 p-3">
            <div className="text-xs text-muted-foreground">Signed in as</div>
            <div className="mt-1 truncate text-sm font-medium">
              {merchant?.name ?? "Merchant"}
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
              {merchant?.id}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="mt-3 w-full justify-start px-2"
              onClick={logout}
            >
              <LogOut className="mr-2 h-4 w-4" />
              Sign out
            </Button>
          </div>
        </div>
      </aside>

      <div className="min-w-0">
        <header className="flex h-14 items-center justify-between border-b border-border/70 px-5">
          <div>
            <h2 className="text-sm font-medium">{title}</h2>
          </div>
          <div className="text-xs text-muted-foreground">Local simulator</div>
        </header>
        <main className="mx-auto w-full max-w-7xl p-5 md:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
