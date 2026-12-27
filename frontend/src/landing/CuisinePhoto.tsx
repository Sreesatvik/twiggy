export function CuisinePhoto({ cuisine }: { cuisine: string }) {
  const file = cuisine.toLowerCase().replaceAll(' ', '-');
  return (
    <span className="shop-art">
      <img
        src={`/cuisines/${file}.jpg`}
        loading="lazy"
        alt="Illustrative food image"
      />
      <span>{cuisine}</span>
    </span>
  );
}
