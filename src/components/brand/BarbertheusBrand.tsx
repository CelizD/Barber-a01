import Image from "next/image";

export function BrandMark({ staff = false, className = "h-8 w-8" }: { staff?: boolean; className?: string }) {
  return <Image src={staff ? "/icons/brand/web-login-staff/barbertheus-staff-icon.png" : "/icons/icon-192.png"} width={192} height={192} alt="BARBERTHEUS" className={className + " rounded-lg object-contain shrink-0"} unoptimized />;
}

export function BrandLogo({ className = "w-64 h-auto", priority = false }: { className?: string; priority?: boolean }) {
  return <Image src="/icons/brand/web-login-staff/barbertheus-login-logo.png" width={1600} height={900} alt="BARBERTHEUS" className={className + " object-contain"} priority={priority} unoptimized />;
}
