import { UserRound } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { SocialProfile } from "@/lib/social";

export function ProfileAvatar({ profile, className }: { profile?: SocialProfile; className?: string }) {
  const initials = profile?.displayName.trim().split(/\s+/).slice(0, 2).map((word) => word[0]).join("");
  return (
    <Avatar className={className}>
      {profile?.avatar && <AvatarImage src={profile.avatar} alt="" />}
      <AvatarFallback>{initials || <UserRound aria-hidden="true" size={17} strokeWidth={1.7} />}</AvatarFallback>
    </Avatar>
  );
}
