/**
 * Staff admin area at /app/admin/* (the router already wraps it in RequireAdmin; every endpoint re-checks on the
 * server). Sub-routes: overview, workspaces (+ detail), codes, tickets (+ thread), blocked domains,
 * file takedown.
 */
import { Route, Routes } from 'react-router';
import { NotFoundPage } from '../../shell';
import { PageHeader } from '../../ui';
import { AdminBlockedDomains } from './AdminBlockedDomains';
import { AdminCodes } from './AdminCodes';
import { AdminFiles } from './AdminFiles';
import { AdminOrgDetailPage, AdminOrgsList } from './AdminOrgs';
import { AdminOverview } from './AdminOverview';
import { AdminTicketDetail, AdminTicketsList } from './AdminTickets';
import { AdminNav } from './common';

export default function AdminPage() {
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Admin" description="Staff tools. Changes here affect customers right away." />
      <AdminNav />
      <Routes>
        <Route index element={<AdminOverview />} />
        <Route path="orgs" element={<AdminOrgsList />} />
        <Route path="orgs/:id" element={<AdminOrgDetailPage />} />
        <Route path="codes" element={<AdminCodes />} />
        <Route path="tickets" element={<AdminTicketsList />} />
        <Route path="tickets/:id" element={<AdminTicketDetail />} />
        <Route path="blocked-domains" element={<AdminBlockedDomains />} />
        <Route path="files" element={<AdminFiles />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </div>
  );
}
