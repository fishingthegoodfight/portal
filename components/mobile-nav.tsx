"use client";

import { Fragment } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { logOut } from "@/components/logout-button";
import { cn } from "@/lib/utils";

export type NavItem = { href: string; label: string };

/** The header on a phone: the same links as the desktop row and menus
 * (in groups: everyone's, their own, leaders' tools), plus Logout,
 * behind one Menu button, so nothing runs off the side of the screen. */
export function MobileNav({ groups, greeting }: { groups: NavItem[][]; greeting: string }) {
  const pathname = usePathname();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="md:hidden" aria-label="Menu">
          <Menu />
          Menu
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal text-muted-foreground">{greeting}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {groups
          .filter((items) => items.length > 0)
          .map((items, i) => (
            <Fragment key={i}>
              {i > 0 && <DropdownMenuSeparator />}
              {items.map((item) => {
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
                return (
                  <DropdownMenuItem key={item.href} asChild>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={cn("py-2 text-base", active && "font-semibold")}
                    >
                      {item.label}
                    </Link>
                  </DropdownMenuItem>
                );
              })}
            </Fragment>
          ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem className="py-2 text-base" onSelect={() => void logOut()}>
          Logout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
