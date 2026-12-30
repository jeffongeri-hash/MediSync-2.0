"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function SiteNav({ links }: { links: { href: string; label: string }[] }) {
  const path = usePathname() ?? "/";
  return (
    <nav className="site-nav" aria-label="Primary">
      {links.map((link) => {
        const active = path === link.href || path.startsWith(`${link.href}/`);
        return (
          <Link key={link.href} href={link.href} aria-current={active ? "page" : undefined}>
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
