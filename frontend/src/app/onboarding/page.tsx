import RequireAuth from "@/components/RequireAuth";
import Onboarding from "@/views/Onboarding";

export default function OnboardingPage() {
  return (
    <RequireAuth>
      <Onboarding />
    </RequireAuth>
  );
}
