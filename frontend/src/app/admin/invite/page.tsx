import { Suspense } from "react";
import AdminInviteView from "@/views/AdminInvite";

export default function AdminInvitePage() {
  return (
    <Suspense fallback={null}>
      <AdminInviteView />
    </Suspense>
  );
}
