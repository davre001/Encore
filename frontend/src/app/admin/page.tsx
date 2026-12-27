import RequireAuth from "@/components/RequireAuth";
import AdminView from "@/views/Admin";

export default function AdminPage() {
  return (
    <RequireAuth>
      <AdminView />
    </RequireAuth>
  );
}
