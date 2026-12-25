import { BackupsSection } from '@/components/admin/BackupsSection';
import { ConfigSection } from '@/components/admin/ConfigSection';
import { RequirePermission } from '@/components/admin/permissions';

export default function AdminSettingsPage() {
  return (
    <div className="space-y-6">
      <RequirePermission permission="config:read">
        <ConfigSection />
      </RequirePermission>
      <RequirePermission permission="backup:create">
        <BackupsSection />
      </RequirePermission>
    </div>
  );
}
