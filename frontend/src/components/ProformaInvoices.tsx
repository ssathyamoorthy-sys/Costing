import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage, openBinary } from '../api';
import { count, date, money, num } from '../lib/format';
import type { ProformaList, Quote } from '../types';
import { Alert } from './Alert';

/** The proforma invoices of a quote, on the quote's own page. Nothing shows until the quote has been sent. */
export function ProformaInvoices({ quote }: { quote: Pick<Quote, 'id' | 'status' | 'updatedAt'> }) {
  const [list, setList] = useState<ProformaList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<ProformaList>(`/proformas?quoteId=${quote.id}`)
      .then(setList)
      .catch((e) => setError(errorMessage(e)));
  }, [quote.id, quote.status, quote.updatedAt]);

  if (error) return <Alert type="error">Proforma invoices: {error}</Alert>;
  if (!list || (!list.proformas.length && !list.mayCreate)) return null;
  const { proformas, quotedQty, leftQty, mayCreate } = list;

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>Proforma invoices</h3>
        {mayCreate && (
          <Link to={`/quotes/${quote.id}/proforma/new`} className="btn small primary">
            Create proforma invoice
          </Link>
        )}
      </div>
      <p className="hint" style={{ margin: 0 }}>
        {!proformas.length
          ? 'None yet. A proforma invoice can cover the whole quote or part of the quantity.'
          : leftQty
            ? `${num(leftQty)} of ${count(quotedQty, 'piece')} are not on a proforma invoice yet.`
            : 'Every quoted piece is on a proforma invoice.'}
      </p>
      {proformas.length > 0 && (
        <div className="table-scroll" style={{ marginTop: 10 }}>
          <table>
            <thead>
              <tr>
                <th>Number</th>
                <th>Date</th>
                <th className="right">Pieces</th>
                <th className="right">Amount</th>
                <th>Made by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {proformas.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/quotes/${quote.id}/proforma/${p.id}`}>{p.number}</Link>{' '}
                    {p.status === 'CANCELLED' && <span className="badge rejected">Cancelled</span>}
                  </td>
                  <td>{date(p.piDate)}</td>
                  <td className="right">{num(p.qty)}</td>
                  <td className="right">{money(p.total, p.currency)}</td>
                  <td>{p.createdBy.name}</td>
                  <td className="right">
                    <button className="btn small" aria-label={`PDF of ${p.number}`} onClick={() => openBinary(`/proformas/${p.id}/pdf`, `${p.number}.pdf`).catch((e) => setError(errorMessage(e)))}>
                      PDF
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
