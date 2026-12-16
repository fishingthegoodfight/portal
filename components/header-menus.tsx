"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, LogOut } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { logOut } from "@/components/logout-button";
import type { NavItem } from "@/components/mobile-nav";
import { cn } from "@/lib/utils";

const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

function MenuLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  return items.map((item) => {
    const active = isActive(pathname, item.href);
    return (
      <DropdownMenuItem key={item.href} asChild>
        <Link href={item.href} aria-current={active ? "page" : undefined} className={cn("py-2", active && "font-semibold")}>
          {item.label}
        </Link>
      </DropdownMenuItem>
    );
  });
}

/** Leaders' and admins' tools (Members, Dashboard, Admin) in one dropdown,
 * underlined like a nav link when you're on one of its pages. */
export function ManageMenu({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const active = items.some((item) => isActive(pathname, item.href));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "inline-flex items-center gap-1 border-b-2 pb-0.5 transition-colors outline-none",
          active
            ? "text-foreground font-medium border-foreground"
            : "text-muted-foreground border-transparent hover:text-foreground",
        )}
      >
        Manage
        <ChevronDown className="size-3.5" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <MenuLinks items={items} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Their photo (or initials): opens their own pages and Logout. */
export function AccountMenu({
  avatar,
  greeting,
  items,
}: {
  avatar: React.ReactNode;
  greeting: string;
  items: NavItem[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Your account"
        className="inline-flex items-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {avatar}
        <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal text-muted-foreground">{greeting}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <MenuLinks items={items} />
        <DropdownMenuSeparator />
        <DropdownMenuItem className="py-2" onSelect={() => void logOut()}>
          <LogOut aria-hidden />
          Logout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
