# Home Assistant

Show what you spend and what's due next on a Home Assistant dashboard, or in a phone widget through its companion app. It uses Tally's API with a read-only key, so Home Assistant can't change anything.

## 1. Make a key

In Tally, open **Settings → Integrations → Create read-only key** and copy it. Add it to Home Assistant's `secrets.yaml`, with `Bearer ` in front:

```yaml
tally_key: "Bearer tlyr_..."
```

## 2. Add the sensors

In `configuration.yaml`, with your own server's address and currency:

```yaml
rest:
  - resource: http://tally.local:8080/api/summary
    scan_interval: 1800
    headers:
      Authorization: !secret tally_key
    sensor:
      - name: Subscriptions per month
        unique_id: tally_monthly_total
        value_template: "{{ value_json.monthly_total }}"
        unit_of_measurement: USD
        device_class: monetary
      - name: Subscriptions left this month
        unique_id: tally_left_this_month
        value_template: "{{ value_json.left_this_month }}"
        unit_of_measurement: USD
        device_class: monetary
      - name: Next subscription payment
        unique_id: tally_next_payment
        value_template: >-
          {% set p = value_json.next_payments | first | default(none) %}
          {{ p.name ~ ' on ' ~ p.date if p else 'Nothing due' }}
        json_attributes:
          - next_payments
```

Restart Home Assistant, then look for the three sensors under **Developer tools → States**.

## 3. Show the next payments

Add a **Markdown** card to a dashboard:

```yaml
type: markdown
title: Coming up
content: >-
  {% for p in state_attr('sensor.next_subscription_payment', 'next_payments') or [] %}

  - **{{ p.name }}**: {{ p.amount }} {{ p.currency }}, {{ 'today' if p.days_until == 0 else 'in ' ~ p.days_until ~ ' days' }}

  {% endfor %}
```

The Home Assistant companion apps for iPhone and Android have home screen widgets that can show these sensors.

## What the summary contains

`GET /api/summary` answers with:

```json
{
  "today": "2026-06-15",
  "currency": "USD",
  "monthly_total": 86.4,
  "left_this_month": 27.48,
  "paid_this_month": 58.92,
  "budget_left": 63.6,
  "overdue": 0,
  "next_payments": [
    { "name": "Streaming plan", "date": "2026-06-18", "days_until": 3, "amount": 15.49, "currency": "USD" }
  ]
}
```

Totals are in your main currency; each payment is in its own. `next_payments` covers the next 30 days and lists 5; add `?limit=` for 1 to 12. `budget_left` is `null` without a budget.
