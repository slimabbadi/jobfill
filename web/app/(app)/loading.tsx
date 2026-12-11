export default function Loading() {
  return (
    <>
      <div className="topbar"><span className="skeleton" style={{ width: 96 }} /></div>
      <div className="content" aria-busy="true" aria-label="Loading">
        <span className="skeleton" style={{ width: 260, height: 24 }} />
        <ul className="list">
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="skeleton-row">
              <span className="skeleton" style={{ width: 180 }} />
              <span className="skeleton" style={{ width: 120 }} />
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
