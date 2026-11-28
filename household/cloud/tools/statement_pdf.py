"""Convert text-based Canadian credit card statements to a private CSV."""
import argparse
import calendar
import csv
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
import re

import pdfplumber

MONTHS = {m.upper(): i for i, m in enumerate(calendar.month_abbr) if m}
SHORT_DATE = r"([A-Za-z]{3})\s*(\d{1,2})"
ROW = re.compile(rf"^\s*(?:\d{{1,3}}\s+)?{SHORT_DATE}\s+{SHORT_DATE}\s+(.+)$")
AMOUNT = r"(-?\s*\$?\s*\d[\d,]*\.\d{2})(?:\s*(CR))?"


def candidates(month, day, first, last):
    result = []
    for year in range(first.year, last.year + 1):
        try:
            value = date(year, MONTHS[month.upper()], int(day))
        except (ValueError, KeyError):
            continue
        if first <= value <= last:
            result.append(value)
    return result


def extract_rows(pages, issuer, first, last):
    for page in pages:
        for line in page.splitlines():
            match = ROW.match(line)
            if not match:
                continue
            month, day, posted_month, posted_day, details = match.groups()
            posting = candidates(posted_month, posted_day, first, last)
            if len(posting) != 1:
                continue
            transaction = candidates(month, day, first - timedelta(days=31), posting[0])
            if len(transaction) != 1:
                continue
            if issuer == "td":
                # TD uses a dollar sign and may put a rewards column to its right.
                amount = re.search(r"\s(-?\$\s*\d[\d,]*\.\d{2})(?:\s|$)", details)
                credit = False
            else:
                amount = re.search(r"\s" + AMOUNT + r"\s*$", details)
                credit = bool(amount and amount[2])
            if not amount:
                continue
            payee = details[:amount.start()].strip()
            value = Decimal(re.sub(r"[\s$,]", "", amount[1]))
            if payee and value:
                # Credit card statements print charges as positive and credits as negative.
                yield transaction[0].isoformat(), payee, abs(value) if credit else -value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("issuer", choices=["amex", "scotia", "td"])
    parser.add_argument("pdf", type=Path)
    parser.add_argument("start", type=date.fromisoformat, help="Statement cycle start (YYYY-MM-DD)")
    parser.add_argument("end", type=date.fromisoformat, help="Statement cycle end (YYYY-MM-DD)")
    parser.add_argument("output", type=Path, help="New CSV file outside the repository")
    args = parser.parse_args()
    if not 0 <= (args.end - args.start).days <= 62:
        parser.error("Enter the start and end of one statement cycle.")
    with pdfplumber.open(args.pdf) as pdf:
        rows = list(extract_rows((page.extract_text(x_tolerance=1) or "" for page in pdf.pages), args.issuer, args.start, args.end))
    if not rows:
        parser.error("No matching text transactions found. Check the issuer and cycle dates.")
    with args.output.open("x", newline="", encoding="utf-8") as destination:
        writer = csv.writer(destination)
        writer.writerow(["Date", "Payee", "Amount"])
        writer.writerows(rows)
    print(f"Extracted {len(rows)} rows. Review against the statement before importing.")


if __name__ == "__main__":
    main()
