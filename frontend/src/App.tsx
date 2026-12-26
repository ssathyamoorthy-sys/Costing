import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { Layout } from './components/Layout';
import { Needs } from './components/Needs';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { RawMaterialsPage } from './pages/RawMaterialsPage';
import { ProductsPage } from './pages/ProductsPage';
import { ProductEditPage } from './pages/ProductEditPage';
import { CustomersPage } from './pages/CustomersPage';
import { ItemTypesPage } from './pages/ItemTypesPage';
import { ProcessingChargesPage } from './pages/ProcessingChargesPage';
import { ScenarioRulesPage } from './pages/ScenarioRulesPage';
import { AccessoryTypesPage } from './pages/AccessoryTypesPage';
import { HsnCodesPage } from './pages/HsnCodesPage';
import { ReportsPage } from './pages/ReportsPage';
import { ExchangeRatesPage } from './pages/ExchangeRatesPage';
import { GeneralSettingsPage } from './pages/GeneralSettingsPage';
import { UsersPage } from './pages/UsersPage';
import { EmailAlertsPage } from './pages/EmailAlertsPage';
import { ProformaPage } from './pages/ProformaPage';
import { QuotesListPage } from './pages/QuotesListPage';
import { QuoteDetailPage } from './pages/QuoteDetailPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { LibraryPage } from './pages/LibraryPage';
import { DesignEditPage } from './pages/DesignEditPage';
import { DesignImportPage } from './pages/DesignImportPage';
import { CataloguesPage } from './pages/CataloguesPage';
import { CatalogueEditPage } from './pages/CatalogueEditPage';

function RequireAuth({ children }: { children: JSX.Element }) {
  const { user, loading, offline, retry } = useAuth();
  const location = useLocation();
  if (loading) return <p className="page-loading">Loading...</p>;
  if (offline) {
    return (
      <div className="page-loading">
        <p>{offline}</p>
        <button className="btn primary" onClick={retry}>
          Try again
        </button>
      </div>
    );
  }
  // Remembers the page that was asked for (a link in an e-mail, or where they were when the session
  // ran out), so signing in goes there.
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

// Going from one quote (or design, product, catalogue) straight to another - "Duplicate quote", say -
// changes only the id in the address. Keyed by it, the page starts afresh instead of carrying the first
// one's open forms and half-finished buttons over to the second.
function PerId({ Page }: { Page: () => JSX.Element | null }) {
  const { id } = useParams();
  return <Page key={id ?? 'new'} />;
}

// Layout already asks for the right that opens a page's section. These pages need more than that.
export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route path="/" element={<Dashboard />} />
        <Route path="/quotes" element={<QuotesListPage />} />
        <Route path="/quotes/:id" element={<PerId Page={QuoteDetailPage} />} />
        <Route path="/quotes/:quoteId/proforma/new" element={<Needs any={['proformas.add']}><ProformaPage /></Needs>} />
        <Route path="/quotes/:quoteId/proforma/:id" element={<Needs any={['proformas.view']}><PerId Page={ProformaPage} /></Needs>} />
        <Route path="/templates" element={<TemplatesPage />} />
        <Route path="/library" element={<LibraryPage />} />
        <Route path="/library/new" element={<Needs any={['library.add']}><DesignEditPage /></Needs>} />
        <Route path="/library/import" element={<Needs any={['library.add', 'library.edit']}><DesignImportPage /></Needs>} />
        <Route path="/library/:id" element={<Needs any={['library.add', 'library.edit']}><PerId Page={DesignEditPage} /></Needs>} />
        <Route path="/catalogues" element={<CataloguesPage />} />
        <Route path="/catalogues/new" element={<Needs any={['catalogues.add']}><CatalogueEditPage /></Needs>} />
        <Route path="/catalogues/:id" element={<PerId Page={CatalogueEditPage} />} />
        <Route path="/raw-materials" element={<RawMaterialsPage />} />
        <Route path="/products" element={<ProductsPage />} />
        <Route path="/products/new" element={<Needs any={['products.add']}><ProductEditPage /></Needs>} />
        <Route path="/products/:id" element={<Needs any={['products.edit']}><PerId Page={ProductEditPage} /></Needs>} />
        <Route path="/customers" element={<CustomersPage />} />
        <Route path="/item-types" element={<ItemTypesPage />} />
        <Route path="/processing-charges" element={<ProcessingChargesPage />} />
        <Route path="/scenario-rules" element={<ScenarioRulesPage />} />
        <Route path="/accessory-types" element={<AccessoryTypesPage />} />
        <Route path="/hsn-codes" element={<HsnCodesPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/exchange-rates" element={<ExchangeRatesPage />} />
        <Route path="/general-settings" element={<GeneralSettingsPage />} />
        <Route path="/users" element={<UsersPage />} />
        <Route path="/email-alerts" element={<EmailAlertsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/change-password" element={<ChangePasswordPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
