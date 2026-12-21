"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, BellRing } from "lucide-react";

interface Props {
  tenantId: string;
  initialFollowing: boolean;
  isClientSignedIn: boolean;
  compact?: boolean;
}

export function FollowShopButton({
  tenantId,
  initialFollowing,
  isClientSignedIn,
  compact = false,
}: Props) {
  const router = useRouter();
  const [following, setFollowing] = useState(initialFollowing);
  const [busy, setBusy] = useState(false);

  async function handleToggle() {
    if (!isClientSignedIn) {
      router.push("/clientes");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/client/follows", {
        method: following ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId }),
      });
      if (res.ok) {
        setFollowing(!following);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={handleToggle}
      className={`inline-flex items-center gap-1.5 rounded-full transition-colors text-xs font-medium disabled:opacity-50 ${
        compact ? "px-3.5 py-2" : "px-4 py-1.5"
      } ${
        following
          ? "border border-[#d4b06a]/45 bg-[#d4b06a]/15 text-[#e6c88a]"
          : "border border-white/[0.14] bg-white/[0.04] text-[#f5f5f7] hover:bg-white/[0.09]"
      }`}
    >
      {following ? (
        <>
          <BellRing className="h-3.5 w-3.5 text-[#d4b06a]" />
          Siguiendo
        </>
      ) : (
        <>
          <Bell className="h-3.5 w-3.5 text-[#d4b06a]" />
          Seguir ofertas
        </>
      )}
    </button>
  );
}
