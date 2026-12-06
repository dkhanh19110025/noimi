-- Mã giảm giá cho đơn shop (giảm = tổng các món - total) + đánh dấu lịch đã nhắc qua email.
alter table bookings add column if not exists reminded_at timestamptz;

-- Thay hàm cũ (3 tham số) bằng hàm có p_percent: giảm làm tròn tới 1.000đ, giống applyPercent ở discount.ts.
drop function if exists place_order(uuid, jsonb, text);
create or replace function place_order(p_customer uuid, p_items jsonb, p_note text, p_percent integer default 0)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  c customers%rowtype;
  line record;
  p products%rowtype;
  v_total integer := 0;
  v_discount integer := 0;
  v_order uuid;
  v_code text;
begin
  if p_percent < 0 or p_percent > 100 then raise exception 'BAD_PERCENT'; end if;
  select * into c from customers where id = p_customer;
  if not found then raise exception 'NO_CUSTOMER'; end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'EMPTY_CART';
  end if;

  v_code := 'DH' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
  insert into shop_orders (code, customer_id, customer_name, customer_phone, customer_email, note, total)
  values (v_code, c.id, c.name, c.phone, c.email, nullif(left(coalesce(p_note, ''), 300), ''), 0)
  returning id into v_order;

  for line in
    select (x->>'product_id')::uuid as product_id, sum((x->>'qty')::int)::int as qty
    from jsonb_array_elements(p_items) x
    group by 1
    order by 1
  loop
    if line.qty < 1 or line.qty > 99 then raise exception 'BAD_QTY'; end if;

    select * into p from products where id = line.product_id for update;
    if not found or p.hidden then
      raise exception 'UNAVAILABLE|%', coalesce(p.name, '');
    end if;
    if p.stock < line.qty then
      raise exception 'OUT_OF_STOCK|%|%', p.name, p.stock;
    end if;

    update products set stock = stock - line.qty where id = p.id;
    insert into shop_order_items (order_id, product_id, name, price, qty)
    values (v_order, p.id, p.name, p.price, line.qty);
    v_total := v_total + p.price * line.qty;
  end loop;

  v_discount := least(v_total, (round(v_total * p_percent / 100.0 / 1000) * 1000)::int);
  update shop_orders set total = v_total - v_discount where id = v_order;
  return jsonb_build_object('id', v_order, 'code', v_code, 'total', v_total - v_discount, 'discount', v_discount);
end;
$$;

revoke all on function place_order(uuid, jsonb, text, integer) from public, anon, authenticated;
