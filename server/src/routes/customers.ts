import { FastifyRequest, FastifyInstance } from 'fastify';
import { appState } from '../runtime/state';
import { HttpProblem } from '../http/problem';
import { workflowService } from '../modules/workflow/workflow-service';
import { getCurrentUser } from '../runtime/access';
import { availableEvidencesForFinding, reportPresentationForFinding, visibleEvidencesForFinding } from '../runtime/finding-views';
import { findingStore } from '../runtime/finding-store';

export function registerCustomerRoutes(app: FastifyInstance): void {
  app.get('/api/v1/customers/:cif/case', async (req: FastifyRequest<{ Params: { cif: string }; Querystring: { branchCode?: string } }>) => {
    const user = getCurrentUser(req);
    const accessibleFindings = findingStore.inScope(user)
      .filter(item => item.cif === req.params.cif)
    const branchCodes = new Set(accessibleFindings.map(item => item.branchCode));
    if (!req.query.branchCode && branchCodes.size > 1) {
      throw new HttpProblem(409, 'CUSTOMER_CASE_AMBIGUOUS', 'CIF tồn tại tại nhiều chi nhánh', 'Hãy truyền branchCode để xác định đúng hồ sơ khách hàng, tránh gộp sai dữ liệu giữa các chi nhánh.');
    }
    const customerFindings = accessibleFindings
      .filter(item => !req.query.branchCode || item.branchCode === req.query.branchCode)
      .map(item => ({
        ...item,
        ...reportPresentationForFinding(item),
        allowedActions: workflowService.allowedCommands(item, user),
        evidenceCount: availableEvidencesForFinding(item.id).length,
        evidences: visibleEvidencesForFinding(item.id),
        history: appState.workflowEvents.filter(event => event.findingId === item.id),
      }))
      .sort((a, b) => a.errorCode.localeCompare(b.errorCode));
    if (customerFindings.length === 0) {
      throw new HttpProblem(404, 'CUSTOMER_CASE_NOT_FOUND', 'Không tìm thấy hồ sơ khách hàng', 'Khách hàng không tồn tại hoặc nằm ngoài phạm vi dữ liệu được cấp.');
    }
    const first = customerFindings[0];
    return {
      cif: first.cif,
      customerName: first.customerName,
      clusterName: first.clusterName,
      branchCode: first.branchCode,
      branchName: first.branchName,
      department: first.department,
      officerName: first.officerName,
      deptHeadName: first.deptHeadName,
      creditBalance: first.creditBalance,
      totalExposureAmount: customerFindings.reduce((sum, finding) => sum + finding.exposureAmount, 0),
      totalFindings: customerFindings.length,
      openFindings: customerFindings.filter(finding => finding.workflowStatus !== 'WAIVED_RESOLVED').length,
      findings: customerFindings,
    };
  });
}
