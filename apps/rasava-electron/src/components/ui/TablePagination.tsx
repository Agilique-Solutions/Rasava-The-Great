import { Pagination } from '@astryxdesign/core/Pagination';
import { Toolbar } from '@astryxdesign/core/Toolbar';

export interface TablePaginationProps {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
}

export function TablePagination({
  page,
  pageSize,
  totalItems,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 25, 50],
}: TablePaginationProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, page), totalPages);

  return (
    <Toolbar
      label="Table pagination"
      size="sm"
      dividers={['top']}
      endContent={
        <Pagination
          page={safePage}
          onChange={onPageChange}
          totalItems={totalItems}
          pageSize={pageSize}
          pageSizeOptions={pageSizeOptions}
          onPageSizeChange={onPageSizeChange}
          variant="input"
          size="sm"
        />
      }
    />
  );
}
